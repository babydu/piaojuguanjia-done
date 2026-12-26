/**
 * 票据搜索服务。
 * 负责关键词搜索的有界并发编排，并缓存非私密票据的正文搜索文本。
 * 缓存以 updatedAt 为版本，索引变更、字段定义变更或切换账号时由宿主整体失效。
 * 传入 getSearchStore 后，正文搜索文本还会持久化到 SQLite，二次搜索走 SQL 预筛免读文件。
 */

import { isPrivacySessionUnlocked } from '@/services/security/PrivacySession';
import { type TicketFieldDefinition } from '@/services/ticket-fields/ticketFields';

import { type LocalSettings, type LocalTicket, type TicketIndex, type TicketIndexItem } from './types';
import { buildTicketSearchHaystack, createTicketIndexItem } from './ticketIndexMapping';
import { scoreTicketRelevance } from './ticketRelevance';
import type { SearchTextEntry, SearchTextRepository, SearchTextRow } from './SqliteTicketIndexStore';

/** 正文搜索缓存上限，超出后按插入顺序淘汰最早的票据。 */
const SEARCH_CACHE_MAX_CHARS = 4_000_000;
/** 有界并发读取数：避免上千张票串行 IO，也防止一次性打开全部文件造成内存峰值。 */
const SEARCH_WORKER_COUNT = 6;

export interface TicketSearchServiceOptions {
  ensureInitialized: () => Promise<void>;
  getSettings: () => Promise<LocalSettings>;
  getIndex: () => Promise<TicketIndex>;
  loadTicket: (ticketId: string) => Promise<LocalTicket | null>;
  /** 搜索文本持久化仓库；Web 端或 SQLite 降级时返回 null。 */
  getSearchStore?: () => SearchTextRepository | null;
}

/** FNV-1a 32 位哈希：字段定义变化即让持久化搜索文本失效，不引入额外依赖。 */
function hashFieldDefinitions(definitions: readonly TicketFieldDefinition[]): string {
  const text = JSON.stringify(definitions);
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export class TicketSearchService {
  private readonly cache = new Map<string, { updatedAt: string; haystack: string }>();
  private cacheChars = 0;
  private readonly options: TicketSearchServiceOptions;

  constructor(options: TicketSearchServiceOptions) {
    this.options = options;
  }

  clear(): void {
    this.cache.clear();
    this.cacheChars = 0;
  }

  /** 写入/更新某张票据的正文搜索文本，并按容量上限淘汰最早条目。 */
  cacheHaystack(ticket: LocalTicket, haystack: string): string {
    const previous = this.cache.get(ticket.id);
    if (previous) this.cacheChars -= previous.haystack.length;
    this.cache.set(ticket.id, { updatedAt: ticket.updatedAt, haystack });
    this.cacheChars += haystack.length;
    while (this.cacheChars > SEARCH_CACHE_MAX_CHARS && this.cache.size > 0) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey);
      if (oldest) this.cacheChars -= oldest.haystack.length;
      this.cache.delete(oldestKey);
    }
    return haystack;
  }

  /** 索引项的正文搜索文本：命中缓存直接返回，否则读取元数据后回填。 */
  async getSearchData(
    item: TicketIndexItem,
    definitions: readonly TicketFieldDefinition[],
  ): Promise<{ haystack: string; ticket?: LocalTicket } | null> {
    const cached = this.cache.get(item.id);
    if (cached && cached.updatedAt === item.updatedAt) return { haystack: cached.haystack };
    const ticket = await this.options.loadTicket(item.id);
    if (!ticket) return null;
    const haystack = buildTicketSearchHaystack(ticket, definitions);
    this.cacheHaystack(ticket, haystack);
    return { haystack, ticket };
  }

  async search(keyword: string): Promise<TicketIndexItem[]> {
    await this.options.ensureInitialized();

    const keywordLower = keyword.trim().toLowerCase();
    if (!keywordLower) return [];

    // 字段名只影响扩展关键词；设置损坏时仍保留原有标题/OCR/标签搜索能力。
    const settings = await this.options.getSettings().catch(() => null);
    const fieldDefinitions = settings?.ticketFieldDefinitions ?? [];
    const index = await this.options.getIndex();
    const results: Array<{ item: TicketIndexItem; score: number }> = [];

    // 隐私箱锁定态下，私密票据的标题与内容均不参与搜索，避免泄露存在性
    const privacyUnlocked = isPrivacySessionUnlocked();
    const candidates = privacyUnlocked
      ? index.tickets
      : index.tickets.filter(item => item.isPrivate === false);

    // 持久化搜索文本：一次取版本信息与命中集合，只有命中票据才搬运正文。
    const store = this.options.getSearchStore?.() ?? null;
    const definitionsHash = store ? hashFieldDefinitions(fieldDefinitions) : '';
    let searchRows: Map<string, SearchTextRow> | null = null;
    let hitIds: Set<string> | null = null;
    let hitTexts: Map<string, string> | null = null;
    if (store) {
      try {
        searchRows = await store.getSearchRows();
        hitIds = new Set(await store.searchIds(keywordLower));
        if (hitIds.size > 0) hitTexts = await store.getSearchTexts([...hitIds]);
      } catch (error) {
        // 预筛只是加速；读取失败必须回退到逐张读取，不能影响搜索结果。
        console.warn('[TicketSearch] 读取持久化搜索文本失败，回退到逐张读取:', error);
        searchRows = null;
        hitIds = null;
        hitTexts = null;
      }
    }
    const pendingWrites: SearchTextEntry[] = [];

    const matched = new Array<{ item: TicketIndexItem; score: number } | null>(candidates.length).fill(null);
    const inspect = async (item: TicketIndexItem, candidateIndex: number): Promise<void> => {
      const tagNames = (item.tagRefs ?? []).map(ref => ref.name);
      const baseSignals = {
        keyword: keywordLower,
        title: item.title,
        tagNames,
        collectionName: item.collectionName,
      };
      // 标题和索引内的标签名可直接命中，避免为常见关键词读取票据元数据。
      const indexedHit = item.title.toLowerCase().includes(keywordLower)
        || tagNames.some(name => name.toLowerCase().includes(keywordLower));

      if (indexedHit && !item.isPrivate) {
        matched[candidateIndex] = { item, score: scoreTicketRelevance({ ...baseSignals, haystack: null }) };
        return;
      }

      // 私密票据不缓存正文，且命中索引后仍以解密元数据为准。
      if (item.isPrivate) {
        const privateTicket = await this.options.loadTicket(item.id);
        if (!privateTicket) return;
        let haystack: string | null = null;
        if (!indexedHit) {
          haystack = buildTicketSearchHaystack(privateTicket, fieldDefinitions);
          if (!haystack.includes(keywordLower)) return;
        }
        const matchedItem = createTicketIndexItem(privateTicket, true);
        matched[candidateIndex] = {
          item: matchedItem,
          score: scoreTicketRelevance({
            ...baseSignals,
            title: matchedItem.title,
            tagNames: (matchedItem.tagRefs ?? []).map(ref => ref.name),
            collectionName: matchedItem.collectionName,
            haystack,
          }),
        };
        return;
      }

      // 版本与字段定义哈希都一致的持久化文本可以直接复用，未命中预筛的票据无需读文件。
      const row = searchRows?.get(item.id);
      const reusable = row !== undefined
        && row.updatedAt === item.updatedAt
        && row.definitionsHash === definitionsHash;
      if (reusable) {
        if (!hitIds?.has(item.id)) return;
        const persisted = hitTexts?.get(item.id);
        if (persisted !== undefined && persisted.includes(keywordLower)) {
          matched[candidateIndex] = {
            item,
            score: scoreTicketRelevance({ ...baseSignals, haystack: persisted }),
          };
          return;
        }
      }

      const data = await this.getSearchData(item, fieldDefinitions);
      if (data?.haystack.includes(keywordLower)) {
        const matchedItem = data.ticket ? createTicketIndexItem(data.ticket, true) : item;
        matched[candidateIndex] = {
          item: matchedItem,
          score: scoreTicketRelevance({ ...baseSignals, haystack: data.haystack }),
        };
      }
      if (store && data) {
        pendingWrites.push({
          id: item.id,
          updatedAt: item.updatedAt,
          definitionsHash,
          text: data.haystack,
        });
      }
    };

    let nextIndex = 0;
    const failures: unknown[] = [];
    const workerCount = Math.min(SEARCH_WORKER_COUNT, candidates.length);
    await Promise.all(Array.from({ length: workerCount }, async () => {
      // 失败后不再派发新候选，但每个 worker 都必须等当前 inspect 结束。
      // 否则 Promise.all 提前 reject 会让外层读屏障在其余 IO 仍在途时释放。
      while (nextIndex < candidates.length && failures.length === 0) {
        const candidateIndex = nextIndex++;
        const item = candidates[candidateIndex];
        try {
          await inspect(item, candidateIndex);
        } catch (error) {
          failures.push(error);
          return;
        }
      }
    }));
    // 回填本次实际读取到的搜索文本；写失败只记录，绝不能把用户搜索变成失败。
    if (store && pendingWrites.length > 0) {
      try {
        await store.upsertSearchTexts(pendingWrites);
      } catch (error) {
        console.warn('[TicketSearch] 写入持久化搜索文本失败，下次搜索将重新读取:', error);
      }
    }
    if (failures.length > 0) throw failures[0];
    for (const entry of matched) {
      if (entry) results.push(entry);
    }

    return results
      .sort((left, right) => (
        right.score - left.score
        || right.item.updatedAt.localeCompare(left.item.updatedAt)
        || right.item.createdAt.localeCompare(left.item.createdAt)
      ))
      .map(entry => entry.item);
  }
}
