import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, FlatList, Platform, Switch, TextInput, View, type ViewToken } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import { exportThumbnailQueue } from '@/services/export/ExportThumbnailQueue';
import { Image } from 'expo-image';
import Slider from '@react-native-community/slider';
import * as Crypto from 'expo-crypto';
import { useI18n } from '@/contexts/I18nProvider';
import { useAppOperation } from '@/contexts/AppOperationContext';
import { useSafeSearchParams } from '@/hooks/useSafeRouter';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import AppHeader from '@/components/AppHeader';
import { ThemedText } from '@/components/ThemedText';
import { PressableScale } from '@/components/Motion';
import { unifiedStorageService, type LocalImage, type LocalTicket } from '@/services/local-storage';
import { getPrivacySessionDeadline, getPrivacySessionGeneration, subscribePrivacySession, unlockPrivacySession } from '@/services/security/PrivacySession';
import { verifyPrivacyPassword } from '@/services/security/PrivacyPasswordService';
import { usePrivacyBiometricUnlock } from '@/hooks/usePrivacyBiometricUnlock';
import { parsePdfTicketIds } from '@/services/export/PdfExportService';
import { ExportSession, exportSnapshots, type ExportSnapshot } from '@/services/export/ExportSession';
import { defaultExportOptions, ExportRevision, groupsFromTickets, moveItem, selectedImages, WATERMARK_GAP, type ExportGroup, type ExportOptions } from '@/services/export/exportModel';
import { exportBridge, type ExportResult } from '@/services/export/NativeExport';
import { createStyles } from './styles';

export function Thumbnail({ ticket, image, visible }: { ticket: LocalTicket; image: LocalImage; visible: boolean }) {
  const [uri, setUri] = useState<string | null>(null);
  useEffect(() => {
    let active = visible; let retained = false;
    setUri(null);
    const generation = getPrivacySessionGeneration();
    const privateImage = ticket.isPrivate || image.localPath.endsWith('.enc');
    const valid = () => active && (!privateImage || (generation === getPrivacySessionGeneration() && getPrivacySessionDeadline() > Date.now()));
    const release = () => { if (retained) { retained = false; void unifiedStorageService.releasePrivateImageCache().catch(() => undefined); } };
    const unsubscribe = subscribePrivacySession(unlocked => { if (!unlocked && privateImage) { active = false; setUri(null); release(); } });
    // No original fallback. Missing/large thumbnails remain placeholders; explicit Generate uses the budgeted pipeline.
    if (visible && image.thumbnailPath && image.thumbnailPath !== image.localPath) void exportThumbnailQueue.run(valid, async () => {
      const path = image.thumbnailPath!;
      const info = await FileSystem.getInfoAsync(unifiedStorageService.getTicketImageUri(ticket.id, path));
      if (!valid() || !info.exists || !info.size || info.size > 1024 * 1024) return;
      if (privateImage) { unifiedStorageService.retainPrivateImageCache(); retained = true; }
      try {
        const value = await unifiedStorageService.resolveTicketImageUri(ticket.id, path);
        if (valid()) setUri(value); else release();
      } catch { release(); }
    }).catch(() => undefined);
    return () => { active = false; unsubscribe(); release(); };
  }, [ticket.id, ticket.isPrivate, image.localPath, image.thumbnailPath, visible]);
  return uri && visible ? <Image source={{ uri }} cachePolicy="none" contentFit="contain" style={{ width: 52, height: 64, backgroundColor: '#fff' }} /> : <View style={{ width: 52, height: 64 }} />;
}

export default function PdfExportScreen() {
  const { t, language } = useI18n(); const { theme, isDark } = useTheme(); const { runExclusive, updateOperationProgress } = useAppOperation();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const params = useSafeSearchParams<{ ticketIds?: string | string[]; imageId?: string; format?: string }>();
  const routeKey = JSON.stringify([params.ticketIds, params.imageId]);
  const [tickets, setTickets] = useState<LocalTicket[]>([]);
  const [groups, setGroups] = useState<ExportGroup[]>([]);
  const [options, setOptions] = useState<ExportOptions>(() => defaultExportOptions(params.imageId || params.format === 'images' ? 'images' : 'pdf'));
  const [result, setResult] = useState<ExportResult | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState(false);
  const [locked, setLocked] = useState(false);
  const [password, setPassword] = useState('');
  const [message, setMessage] = useState('');
  const [retryPreview, setRetryPreview] = useState(false);
  const cancelRequested = useRef(false);
  const [destination, setDestination] = useState<string | null>(null);
  const snapshots = useRef<ExportSnapshot[]>([]);
  const groupsRef = useRef<ExportGroup[]>([]);
  const session = useRef<ExportSession | null>(null);
  const revision = useRef(new ExportRevision());
  const draftKey = useRef(Crypto.randomUUID());
  const busyRef = useRef(false);
  const mounted = useRef(true);
  const live = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const destinationRef = useRef<string | null>(null);
  const selectedPrivate = useRef(false);
  const [visibleKeys, setVisibleKeys] = useState<Set<string>>(new Set());
  const [thumbnailsStopped, setThumbnailsStopped] = useState(false);
  const [residual, setResidual] = useState(0);
  const [recoveryLimited, setRecoveryLimited] = useState(0);
  const refreshCleanup = useCallback(async () => {
    try {
      const status = await exportBridge().cleanupStatus();
      if (mounted.current) { setResidual(status.residual); setRecoveryLimited(status.recoveryLimited); }
    } catch { if (mounted.current) setRecoveryLimited(-1); }
  }, []);
  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => setVisibleKeys(new Set(viewableItems.map(item => item.key)))).current;
  const releaseDestination = useCallback(async (token: string) => {
    try {
      const status = await exportBridge().forgetDestination(token);
      if (mounted.current) { setResidual(status.residual); setRecoveryLimited(status.recoveryLimited); }
    } catch { if (mounted.current) { setResidual(-1); setRecoveryLimited(-1); } }
  }, []);

  const clearPreview = useCallback(() => {
    revision.current.invalidate(); live.current = false; setRetryPreview(false);
    if (timer.current) clearTimeout(timer.current);
    const old = session.current; session.current = null;
    if (old) void old.cancel().catch(() => undefined);
    setResult(null); setPreview(null); setPage(0);
  }, []);
  const hidePrivate = useCallback(() => {
    if (!selectedPrivate.current) return;
    live.current = false; clearPreview(); setTickets([]); setLocked(true); setPassword('');
    setMessage(t('隐私会话已失效，请重新解锁并预览'));
  }, [clearPreview, t]);
  useEffect(() => {
    const unsubscribe = subscribePrivacySession(unlocked => { if (!unlocked) hidePrivate(); });
    const state = AppState.addEventListener('change', value => { if (value !== 'active') hidePrivate(); });
    return () => { unsubscribe(); state.remove(); };
  }, [hidePrivate]);
  useEffect(() => {
    mounted.current = true;
    const guard = revision.current;
    return () => {
      mounted.current = false; guard.invalidate(); if (timer.current) clearTimeout(timer.current);
      if (session.current) void session.current.cancel().catch(() => undefined);
      if (destinationRef.current && Platform.OS === 'android') void releaseDestination(destinationRef.current);
    };
  }, [releaseDestination]);
  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const refresh = () => { void refreshCleanup(); };
    refresh(); const state = AppState.addEventListener('change', value => { if (value === 'active') refresh(); });
    const refreshTimer = setInterval(() => { if (AppState.currentState === 'active') refresh(); }, 30_000);
    return () => { state.remove(); clearInterval(refreshTimer); };
  }, [refreshCleanup]);
  const errorMessage = (error: unknown, phase?: 'render' | 'preview') => {
    const code = (error as { code?: string })?.code;
    const text = error instanceof Error ? error.message : '';
    const known = ['导出选择已失效，请重新选择', '水印请输入1至60字，不含控制字符', '水印参数无效', '证件模式需每票选择两图并明确指定正面', '请至少选择一项导出内容', '导出已取消，请重新预览', '隐私会话已失效，请重新解锁并预览', '预览已过期，请重新生成', 'PDF 最多1000张图片、200页、200张票据', '图片缺失或超出导出预算', '单次最多50张图片，单图32MB及1600万像素，总计256MB'];
    if (known.includes(text)) return t(text);
    if (['单次最多导出 1000 张票据图片', '单次最多导出 200 张票据', 'PDF 最多支持 200 页，请减少导出内容或缩短文本', 'PDF 超过 200 页，请减少导出内容或票据数量'].includes(text)) return t('PDF 最多1000张图片、200页、200张票据');
    if (code === 'LOCKED') { hidePrivate(); return t('隐私会话已失效，请重新解锁并预览'); }
    if (code === 'CANCELLED') return t('导出已取消，请重新预览');
    if (code === 'EXPIRED') return t('预览已过期，请重新生成');
    if (code === 'OUTPUT_BUDGET' || code === 'STORAGE') return t('实际输出超过256MB或缓存空间不足，请减少内容');
    if (code === 'IMAGE_BUDGET' || code === 'MEMORY' || code === 'PDF_BUDGET' || code === 'ERR_PDF_MEMORY') return t('图片缺失或超出导出预算');
    if (code === 'SOURCE') return t('导出选择已失效，请重新选择');
    if (phase) {
      // Allow only fixed diagnostic codes, never native exception messages or arbitrary bridge data.
      const safeCode = typeof code === 'string' && (/^(?:PDF_BRIDGE|PDF_RENDER|PREVIEW_RENDER|SOURCE_COPY|SOURCE_VERIFY|IMAGE_RENDER)_(?:TYPE|IO|FAILED)$/.test(code) || /^ERR_PDF_(?:FILE_NAME|PAGES|PAGE|ELEMENTS|ELEMENT|TEXT|TEXT_LAYOUT|IMAGE_URI|IMAGE|DATA|COLOR|LINE)$/.test(code)) ? code : phase === 'preview' ? 'PREVIEW' : 'EXPORT';
      return phase === 'preview'
        ? t('读取实际文件预览失败（{code}）。尚未保存或分享，请重新生成预览。', { code: safeCode })
        : t('生成导出文件失败（{code}）。尚未保存或分享，请重试；仍失败可减少内容或改用图片导出。', { code: safeCode });
    }
    return t('导出未完成，请检查选择、存储空间及目标应用后重试');
  };

  const load = useCallback(async () => {
    if (Platform.OS !== 'android' || busyRef.current) return;
    busyRef.current = true; setBusy(true);
    const generation = getPrivacySessionGeneration();
    try {
      const ids = parsePdfTicketIds(params.ticketIds);
      const loaded = await runExclusive(t('读取导出票据'), async mutation => {
        const values: LocalTicket[] = [];
        for (const id of ids) {
          const ticket = await mutation.getTicketForExport(id);
          if (!ticket || ticket.trashedAt) throw new Error('SELECTION');
          values.push(ticket);
        }
        return values;
      });
      const nextSnapshots = exportSnapshots(loaded);
      const privateSelection = nextSnapshots.some(item => item.isPrivate || item.encrypted);
      selectedPrivate.current = privateSelection;
      if (privateSelection && (generation !== getPrivacySessionGeneration() || getPrivacySessionDeadline() <= Date.now())) throw new Error('LOCKED');
      if (snapshots.current.length && JSON.stringify(snapshots.current) !== JSON.stringify(nextSnapshots)) throw new Error('CHANGED');
      const nextGroups = groupsRef.current.length ? groupsRef.current : groupsFromTickets(loaded, params.imageId);
      nextGroups.forEach(group => selectedImages(group, loaded.find(ticket => ticket.id === group.ticketId)!));
      if (!mounted.current) return;
      snapshots.current = nextSnapshots; groupsRef.current = nextGroups;
      setGroups(nextGroups); setTickets(loaded); setLocked(false); setMessage('');
    } catch {
      if (!mounted.current) return;
      setTickets([]);
      setLocked(getPrivacySessionDeadline() <= Date.now());
      setMessage(t('导出选择不可读取；若含私密票据请解锁，否则返回重新选择'));
    } finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  }, [params.ticketIds, params.imageId, runExclusive, t]);
  useEffect(() => { void load(); /* Route initialization only: unlocking reloads explicitly. */
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [routeKey]);
  useEffect(() => {
    if (!result) return;
    const timeout = setTimeout(() => { live.current = false; clearPreview(); setMessage(t('预览已过期，请重新生成')); }, Math.max(0, result.expiresAt - Date.now()));
    return () => clearTimeout(timeout);
  }, [result, clearPreview, t]);

  const invalidateDraft = () => {
    clearPreview(); draftKey.current = Crypto.randomUUID(); setMessage('');
    if (destinationRef.current) void releaseDestination(destinationRef.current);
    destinationRef.current = null; setDestination(null);
  };
  const cancel = () => {
    cancelRequested.current = true;
    updateOperationProgress({ stage: t('正在停止导出，请等待安全收尾'), current: 0, total: 0 });
    live.current = false; setThumbnailsStopped(true);
    if (destinationRef.current) { void releaseDestination(destinationRef.current); destinationRef.current = null; setDestination(null); }
    if (timer.current) clearTimeout(timer.current);
    revision.current.invalidate();
    setPreview(null); setResult(null); setMessage(t('正在停止导出，请等待安全收尾'));
    if (session.current) void session.current.cancel().catch(() => undefined);
  };
  const generate = async (configuration = options) => {
    if (busyRef.current || locked || !tickets.length) return;
    clearPreview();
    busyRef.current = true; cancelRequested.current = false; setBusy(true); setMessage('');
    const version = revision.current.current();
    let phase: 'render' | 'preview' = 'render';
    let job: ExportSession | null = null;
    const current = () => mounted.current && revision.current.accepts(version);
    try {
      const created = new ExportSession(draftKey.current, groups, { ...configuration, language }, snapshots.current); job = created; session.current = created;
      const output = await runExclusive(t('生成导出预览'), async mutation => {
        try {
          updateOperationProgress({ stage: t('正在校验来源并生成导出文件'), current: 0, total: 0 });
          const rendered = await created.render(mutation);
          if (!current()) throw new Error('导出已取消，请重新预览');
          phase = 'preview';
          updateOperationProgress({ stage: t('正在读取实际文件的首张预览'), current: 0, total: 0 });
          const uri = await created.preview(0);
          if (!current()) throw new Error('导出已取消，请重新预览');
          return { rendered, uri };
        } catch (error) {
          await created.cancel().catch(() => undefined);
          throw error;
        }
      }, cancel);
      if (current()) { setResult(output.rendered); setPreview(output.uri); setPage(0); live.current = true; }
      else await created.cancel();
    } catch (error) {
      await job?.cancel().catch(() => undefined);
      if (current()) { session.current = null; setMessage(errorMessage(error, phase)); setRetryPreview(true); }
    } finally {
      busyRef.current = false;
      if (mounted.current) {
        setBusy(false);
        if (cancelRequested.current && session.current === job) {
          session.current = null; setMessage(t('导出已取消，请重新预览')); setRetryPreview(true);
        }
      }
    }
  };
  const changeOptions = (next: ExportOptions, watermarkChanged = false) => {
    if (busyRef.current) return;
    const refresh = watermarkChanged && (live.current || timer.current !== null);
    invalidateDraft(); setOptions(next);
    if (refresh) timer.current = setTimeout(() => { void generate(next); }, 650);
  };
  const changeGroups = (next: ExportGroup[]) => {
    if (busyRef.current) return;
    invalidateDraft(); groupsRef.current = next; setGroups(next);
  };
  const updateGroup = (index: number, group: ExportGroup) => changeGroups(groups.map((current, i) => i === index ? group : current));
  const turnPage = async (next: number) => {
    if (busyRef.current || !session.current || !result || next < 0 || next >= result.pages) return;
    busyRef.current = true; cancelRequested.current = false; setBusy(true); setPreview(null); setMessage('');
    const version = revision.current.current(); const job = session.current;
    try {
      const uri = await runExclusive(t('读取实际文件预览'), async () => job.preview(next), cancel);
      if (mounted.current && revision.current.accepts(version)) { setPreview(uri); setPage(next); }
    } catch (error) {
      if (mounted.current && revision.current.accepts(version)) { clearPreview(); setMessage(errorMessage(error, 'preview')); setRetryPreview(true); }
    } finally {
      busyRef.current = false;
      if (mounted.current) {
        setBusy(false);
        if (cancelRequested.current && session.current === job) { session.current = null; setMessage(t('导出已取消，请重新预览')); setRetryPreview(true); }
      }
    }
  };
  const chooseDestination = async () => {
    if (busyRef.current || !result) return;
    busyRef.current = true; setBusy(true);
    const key = draftKey.current;
    try {
      const token = await exportBridge().pickDestination(result.id);
      if (token && mounted.current && key === draftKey.current) {
        if (destinationRef.current) void releaseDestination(destinationRef.current);
        destinationRef.current = token; setDestination(token);
        await refreshCleanup();
        setMessage(t('位置已选择，尚未保存。请检查预览后再次确认；若已锁定，先重新解锁并生成预览。'));
      } else if (token) await releaseDestination(token);
    } catch (error) { if (mounted.current) setMessage(errorMessage(error)); }
    finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };
  const confirm = () => new Promise<boolean>(resolve => Alert.alert(t('确认导出未加密副本'), t('副本将离开隐私箱保护。已保存或被第三方复制的文件无法撤回；水印不保证防复制。是否继续？'), [
    { text: t('取消'), style: 'cancel', onPress: () => resolve(false) }, { text: t('继续'), onPress: () => resolve(true) },
  ], { cancelable: true, onDismiss: () => resolve(false) }));
  const deliver = async (save: boolean) => {
    if (busyRef.current || !result || !preview || !session.current || (save && !destinationRef.current)) return;
    const job = session.current;
    busyRef.current = true; setBusy(true);
    try {
      if (!(await confirm()) || !mounted.current) {
        if (save && destinationRef.current) { await releaseDestination(destinationRef.current); destinationRef.current = null; setDestination(null); }
        return;
      }
      const outcome = await runExclusive(t('交付导出副本'), mutation => job.deliver(mutation, save ? destinationRef.current : null), cancel);
      if (!mounted.current) return;
      if (outcome !== 'opened') {
        setResidual(outcome.residual); setRecoveryLimited(outcome.recoveryLimited);
        if (outcome.destinationReleased) { destinationRef.current = null; setDestination(null); }
      }
      setMessage(outcome === 'opened' ? t('已打开系统分享，不代表已发送。若接收应用不支持多文件，请保存到目录或减少选择。') : t('已保存 {saved}，失败 {failed}，未处理 {pending}。重试只处理未成功项。', { saved: outcome.saved, failed: outcome.failed, pending: outcome.unprocessed }));
    } catch (error) { if (mounted.current) setMessage(errorMessage(error)); }
    finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };
  const unlock = async () => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    const generation = getPrivacySessionGeneration();
    try {
      if (!(await verifyPrivacyPassword(password))) { setMessage(t('密码错误')); return; }
      if (!mounted.current || AppState.currentState !== 'active' || generation !== getPrivacySessionGeneration()) return;
      unlockPrivacySession(); setPassword('');
      busyRef.current = false; await load(); // Never resumes rendering, saving or sharing automatically.
    } catch { setMessage(t('验证失败，请稍后重试')); }
    finally { busyRef.current = false; if (mounted.current) setBusy(false); }
  };
  const handleBiometricUnlocked = async () => {
    if (busyRef.current) return;
    busyRef.current = true; setBusy(true);
    const generation = getPrivacySessionGeneration();
    try {
      if (!mounted.current || AppState.currentState !== 'active' || generation !== getPrivacySessionGeneration()) return;
      unlockPrivacySession(); setPassword('');
      busyRef.current = false;
      await load();
    } finally {
      busyRef.current = false;
      if (mounted.current) setBusy(false);
    }
  };
  const { biometricAvailable, biometricAuthenticating, unlockWithBiometrics } = usePrivacyBiometricUnlock(handleBiometricUnlocked);
  const button = (label: string, action: () => void, disabled = false, selected = false) => (
    <PressableScale accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled: disabled || busy, selected }} disabled={disabled || busy} onPress={action} style={[styles.control, selected && styles.layoutSelected, (disabled || busy) && styles.exportButtonDisabled]}>
      <ThemedText style={{ color: selected ? theme.accent : theme.textPrimary }}>{label}</ThemedText>
    </PressableScale>
  );

  const rows = !locked && Platform.OS === 'android' ? groups.flatMap((group, index) => {
    const ticket = tickets.find(item => item.id === group.ticketId);
    if (!ticket) return [];
    const available = [...ticket.images].sort((a, b) => a.sortOrder - b.sortOrder);
    const display = [...group.imageIds.map(id => available.find(image => image.id === id)!), ...available.filter(image => !group.imageIds.includes(image.id))];
    return [{ key: group.ticketId, ticket, group, index, image: null as LocalImage | null, available }, ...display.map(image => ({ key: `${group.ticketId}/${image.id}`, ticket, group, index, image, available }))];
  }) : [];
  const renderRow = ({ item }: { item: typeof rows[number] }) => {
    const { ticket, group, index, image, available } = item;
    if (!image) return <View style={styles.groupHeader}>
      <ThemedText style={styles.sectionTitle}>{index + 1}. {ticket.title}</ThemedText>
      <View style={styles.controls}>
        {button(t('票据上移'), () => changeGroups(moveItem(groups, index, -1)), index === 0)}
        {button(t('票据下移'), () => changeGroups(moveItem(groups, index, 1)), index === groups.length - 1)}
        {button(t('全选图片'), () => { setThumbnailsStopped(false); updateGroup(index, { ...group, imageIds: [...group.imageIds, ...available.filter(value => !group.imageIds.includes(value.id)).map(value => value.id)], frontImageId: undefined }); })}
        {button(t('清除图片'), () => updateGroup(index, { ...group, imageIds: [], frontImageId: undefined }))}
      </View>
    </View>;
    const order = group.imageIds.indexOf(image.id); const chosen = order >= 0;
    const label = t('图片 {number}', { number: available.findIndex(value => value.id === image.id) + 1 });
    return <View style={styles.imageRow}>
      <Thumbnail ticket={ticket} image={image} visible={visibleKeys.has(item.key) && chosen && !thumbnailsStopped} />
      <View style={{ flex: 1, gap: 4 }}>
        <View style={styles.controls}><ThemedText>{label}{chosen ? ` · ${order + 1}` : ''}</ThemedText>
          <Switch value={chosen} disabled={busy} accessibilityLabel={t('选择 {name}', { name: label })} onValueChange={value => { setThumbnailsStopped(false); updateGroup(index, { ...group, imageIds: value ? [...group.imageIds, image.id] : group.imageIds.filter(id => id !== image.id), frontImageId: group.frontImageId === image.id ? undefined : group.frontImageId }); }} />
        </View>
        {chosen && <View style={styles.controls}>
          {button(t('图片上移'), () => updateGroup(index, { ...group, imageIds: moveItem(group.imageIds, order, -1) }), order === 0)}
          {button(t('图片下移'), () => updateGroup(index, { ...group, imageIds: moveItem(group.imageIds, order, 1) }), order === group.imageIds.length - 1)}
          {options.format === 'pdf' && options.layout === 'id-card' && button(group.frontImageId === image.id ? t('正面已指定') : t('指定为正面'), () => updateGroup(index, { ...group, frontImageId: image.id }), group.imageIds.length !== 2, group.frontImageId === image.id)}
        </View>}
      </View>
    </View>;
  };
  return <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
    <AppHeader showBack title={t('分享与导出')} />
    {message ? <View accessibilityRole="alert" accessibilityLiveRegion="polite" style={styles.feedback}>
      <ThemedText style={retryPreview ? styles.error : styles.summary}>{message}</ThemedText>
      {retryPreview && !locked && tickets.length > 0 && button(t('重试生成预览'), () => { void generate(); })}
    </View> : null}
    <FlatList data={rows} keyExtractor={item => item.key} renderItem={renderRow}
      initialNumToRender={8} maxToRenderPerBatch={8} windowSize={3}
      onViewableItemsChanged={onViewableItemsChanged} viewabilityConfig={{ itemVisiblePercentThreshold: 10 }}
      extraData={[visibleKeys, options, busy, thumbnailsStopped]} contentContainerStyle={styles.content}
      ListHeaderComponent={<View style={styles.section}>
      <ThemedText style={styles.summary}>{t('选择图片 → 配置副本 → 实际预览 → 保存或分享')}</ThemedText>
      <ThemedText style={styles.sectionHint}>{t('仅本机处理。独立图片最多50张、单图1600万像素；PDF最多1000图／200页／200票据。单图32MB，总输入及输出各256MB。')}</ThemedText>
      <ThemedText style={styles.sectionHint}>{t('无水印≠无损原文件：JPEG 品质95，保留像素、校正方向、清除位置等元数据，透明区域变为白色；不改存档。PDF 等比适配，不裁切。')}</ThemedText>
      {Platform.OS !== 'android' ? <ThemedText style={styles.error}>{t('当前版本仅支持 Android 本地导出')}</ThemedText> : <>
        {busy && <ActivityIndicator color={theme.accent} />}
        {busy && session.current && <PressableScale accessibilityRole="button" accessibilityLabel={t('取消导出')} onPress={cancel} style={styles.control}><ThemedText>{t('取消导出')}</ThemedText></PressableScale>}
        {locked ? <View style={styles.section}>
          <ThemedText style={styles.sectionTitle}>{t('解锁后需重新预览及确认，不会自动外发')}</ThemedText>
          <TextInput secureTextEntry value={password} onChangeText={setPassword} editable={!busy} maxLength={128} autoCorrect={false} accessibilityLabel={t('隐私箱密码')} style={styles.input} />
          {button(t('解锁'), () => { void unlock(); }, !password)}
          {biometricAvailable ? button(t('使用生物识别解锁'), () => { void unlockWithBiometrics(); }, busy || biometricAuthenticating) : null}
        </View> : !tickets.length && !busy ? button(t('重新读取选择'), () => { void load(); }) : <ThemedText style={styles.sectionTitle}>{t('图片选择与顺序')}</ThemedText>}
        <ThemedText style={styles.sectionHint}>{t('仅加载可见且已选图片的缩略图；缺失时留空，原图仅在生成实际预览后读取。')}</ThemedText>
        {residual !== 0 && <ThemedText accessibilityLiveRegion="polite" style={styles.error}>{t('未能确认清理的目标数量：{count}，请检查系统文件位置。', { count: residual < 0 ? '?' : residual })}</ThemedText>}
        {recoveryLimited !== 0 && <ThemedText accessibilityLiveRegion="polite" style={styles.error}>{t('持久访问或授权释放未确认：{count}。重启后自动清理可能受限，请检查系统文件位置。', { count: recoveryLimited < 0 ? '?' : recoveryLimited })}</ThemedText>}
      </>}
      </View>}
      ListFooterComponent={Platform.OS === 'android' && !locked && tickets.length > 0 ? <View style={styles.section}>
          <View style={styles.section}>
            <ThemedText style={styles.sectionTitle}>{t('输出格式')}</ThemedText>
            <View style={styles.controls}>{button(t('独立 JPEG 图片'), () => changeOptions({ ...options, format: 'images' }), false, options.format === 'images')}{button(t('合并 PDF'), () => changeOptions({ ...options, format: 'pdf' }), false, options.format === 'pdf')}</View>
            {options.format === 'pdf' && <>
              <View style={styles.controls}>{(['single', 'auto', 'id-card'] as const).map((layout, i) => <React.Fragment key={layout}>{button([t('一图一页'), t('智能排版'), t('证件正反面')][i], () => changeOptions({ ...options, layout }), false, options.layout === layout)}</React.Fragment>)}</View>
              {options.layout === 'id-card' && <ThemedText style={styles.sectionHint}>{t('每张票据恰好选择两图，并在上方指定正面；另一张为背面。可重新指定以交换。')}</ThemedText>}
              <ThemedText style={styles.sectionTitle}>{t('高级内容（默认仅图片）')}</ThemedText>
              {(['images', 'basicInfo', 'ocrText', 'summary', 'notes'] as const).map((key, i) => <View key={key} style={styles.optionRow}>
                <ThemedText style={styles.optionText}>{[t('票据图片'), t('标题、日期、地点、合集和标签'), t('识别文本'), t('分析摘要'), t('备注')][i]}</ThemedText>
                <Switch disabled={busy} accessibilityLabel={[t('票据图片'), t('基本信息'), t('识别文本'), t('分析摘要'), t('备注')][i]} value={options.content[key]} onValueChange={value => changeOptions({ ...options, content: { ...options.content, [key]: value } })} />
              </View>)}
              <View style={styles.controls}>{(['compact', 'standard', 'loose'] as const).map((margin, i) => <React.Fragment key={margin}>{button([t('紧凑'), t('标准'), t('宽松')][i], () => changeOptions({ ...options, margin }), false, options.margin === margin)}</React.Fragment>)}</View>
            </>}
          </View>
          <View style={styles.section}>
            <View style={styles.optionRow}><ThemedText style={styles.sectionTitle}>{t('用途水印（可关闭）')}</ThemedText><Switch disabled={busy} accessibilityLabel={t('用途水印（可关闭）')} value={options.watermark.enabled} onValueChange={enabled => changeOptions({ ...options, watermark: { ...options.watermark, enabled } }, true)} /></View>
            {options.watermark.enabled && <>
              <TextInput value={options.watermark.text} onChangeText={text => changeOptions({ ...options, watermark: { ...options.watermark, text } }, true)} editable={!busy} accessibilityLabel={t('水印用途文字，最多60字')} placeholder={t('请填写本次用途，不会保存水印文字')} placeholderTextColor={theme.textMuted} style={styles.input} autoCorrect={false} />
              <ThemedText>{t('透明度 {value}%（越高越淡）', { value: options.watermark.transparency })}</ThemedText>
              <Slider disabled={busy} minimumValue={0} maximumValue={90} step={1} value={options.watermark.transparency} onValueChange={transparency => changeOptions({ ...options, watermark: { ...options.watermark, transparency } }, true)} accessibilityLabel={t('水印透明度，越高越淡')} accessibilityValue={{ min: 0, max: 90, now: options.watermark.transparency }} minimumTrackTintColor={theme.accent} />
              <View style={styles.controls}>{(['sparse', 'medium', 'dense'] as const).map((density, i) => <React.Fragment key={density}>{button([t('疏'), t('中'), t('密')][i], () => changeOptions({ ...options, watermark: { ...options.watermark, density } }, true), false, options.watermark.density === density)}</React.Fragment>)}</View>
              <ThemedText style={styles.sectionHint}>{t('重复间距 {gap}；首次生成预览后，水印调整将自动更新实际预览。', { gap: WATERMARK_GAP[options.watermark.density] })}</ThemedText>
            </>}
            <ThemedText style={styles.sectionHint}>{t('水印 PDF 逐页按240 DPI、JPEG品质95栅格化，单页最多1600万像素；文字也会栅格化，不嵌入完整无水印原图。')}</ThemedText>
          </View>
          {button(t('生成实际预览'), () => { void generate(); })}
          {result && <View style={styles.section}>
            <ThemedText style={styles.sectionTitle}>{t('实际输出：{files} 个文件，{pages} 页／张，{size} MB', { files: result.count, pages: result.pages, size: (result.bytes / 1024 / 1024).toFixed(2) })}</ThemedText>
            {preview && <Image key={preview} source={{ uri: preview }} cachePolicy="none" contentFit="contain" style={styles.preview} accessibilityLabel={t('实际导出预览')} />}
            <View style={styles.controls}>{button(t('上一页'), () => { void turnPage(page - 1); }, page === 0)}<ThemedText>{page + 1} / {result.pages}</ThemedText>{button(t('下一页'), () => { void turnPage(page + 1); }, page === result.pages - 1)}</View>
            <ThemedText style={styles.sectionHint}>{t('预览是最终文件的缩小视图；输出副本保留5分钟，接收应用需及时读取。已被打开或复制的内容无法撤回。')}</ThemedText>
            {button(destination ? t('重新选择保存位置') : t('选择保存位置'), () => { void chooseDestination(); })}
            {destination && button(t('确认保存／重试未成功项'), () => { void deliver(true); }, !preview)}
            {button(t('系统分享'), () => { void deliver(false); }, !preview)}
            <ThemedText style={styles.sectionHint}>{t('取消会阻止新的写入授权；已获授权或进入文件提供方的写入无法保证撤回。')}</ThemedText>
            <ThemedText style={styles.sectionHint}>{t('保存不会打开分享。多图片一次分享多附件；不支持时请保存到目录或减少选择。失败项可能留下部分副本，请检查目标位置。')}</ThemedText>
          </View>}
        </View> : null}
    />
  </Screen>;
}
