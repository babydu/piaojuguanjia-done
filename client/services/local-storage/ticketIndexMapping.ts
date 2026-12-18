import { buildStructuredSearchText, type TicketFieldDefinition, type TicketMoney } from '@/services/ticket-fields/ticketFields';
import {
  type LocalTicket,
  type TicketIndex,
  type TicketIndexItem,
} from './types';
import { isSafeRelativeImagePath } from './storagePaths';

export function createPrivateIndexPlaceholder(ticketId: string): TicketIndexItem {
  return {
    id: ticketId,
    title: '私密票据',
    ticketDate: null,
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    isCloudSynced: false,
    isPrivate: true,
    imageCount: 0,
    metadataPending: true,
  };
}

/** 私密票据的标题、日期、金额、自定义字段、合集和缩略图绝不写入明文索引。 */
export function createTicketIndexItem(
  ticket: LocalTicket,
  includePrivateMetadata = false,
): TicketIndexItem {
  if (ticket.isPrivate && !includePrivateMetadata) return createPrivateIndexPlaceholder(ticket.id);
  const rawThumb = ticket.images[0]?.thumbnailPath;
  const thumbnailPath = (rawThumb && isSafeRelativeImagePath(rawThumb) ? rawThumb : undefined)
    || ticket.images[0]?.localPath;
  return {
    id: ticket.id,
    title: ticket.title,
    ticketDate: ticket.ticketDate || null,
    createdAt: ticket.createdAt,
    updatedAt: ticket.updatedAt,
    isCloudSynced: ticket.isCloudSynced,
    isPrivate: ticket.isPrivate,
    cloudId: ticket.cloudId,
    collectionId: ticket.collectionId,
    collectionName: ticket.collectionName,
    tagRefs: ticket.tagRefs?.map(ref => ({ ...ref })),
    hasOcr: Boolean(ticket.ocrText?.trim()),
    thumbnailPath,
    imageCount: ticket.images.length,
    ...(ticket.amount ? {
      amount: ticket.amount,
      currency: ticket.currency,
    } : {}),
  };
}

export function isTicketIndexSnapshot(value: unknown): value is TicketIndex {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Partial<TicketIndex>;
  return Array.isArray(snapshot.tickets)
    && snapshot.tickets.every(item => item && typeof item.id === 'string' && typeof item.title === 'string');
}

export function buildTicketSearchHaystack(
  ticket: LocalTicket,
  definitions: readonly TicketFieldDefinition[],
): string {
  return [
    ticket.summary,
    ticket.notes,
    ticket.location,
    ticket.ocrText,
    ...ticket.tags,
    buildStructuredSearchText(ticket, definitions),
  ].filter(Boolean).join('\n').toLowerCase();
}

/** 金额或币种任一显式提交都重新计算，允许只更新已有金额的币种。 */
export function resolveTicketMoneyForUpdate(
  ticket: Pick<LocalTicket, 'amount' | 'currency'>,
  data: { amount?: unknown; currency?: unknown },
  normalize: (amount: unknown, currency: unknown) => TicketMoney,
): TicketMoney {
  const hasAmountInput = Object.prototype.hasOwnProperty.call(data, 'amount');
  const hasCurrencyInput = Object.prototype.hasOwnProperty.call(data, 'currency');
  if (!hasAmountInput && !hasCurrencyInput) {
    return { amount: ticket.amount, currency: ticket.currency };
  }
  const amount = hasAmountInput ? data.amount : ticket.amount;
  return normalize(amount, data.currency ?? ticket.currency);
}
