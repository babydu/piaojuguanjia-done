import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  View,
  FlatList,
  ActivityIndicator,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { Image } from 'expo-image';
import { IconSize, Spacing } from '@/constants/theme';
import { localTicketService, type LocalTicket } from '@/services/local-storage';
import { isPrivacySessionUnlocked, subscribePrivacySession } from '@/services/security/PrivacySession';
import { PressableScale } from '@/components/Motion';
import { ConfirmDialog, EmptyState, TicketListSkeleton } from '@/components/ui';
import { createStyles } from './styles';

export default function RecycleBinScreen() {
  const { t, formatDate } = useI18n();
  const { theme, isDark } = useTheme();
  const router = useRouter();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [deletedTickets, setDeletedTickets] = useState<LocalTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [actioningId, setActioningId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<LocalTicket | null>(null);
  const [unlockPromptVisible, setUnlockPromptVisible] = useState(false);
  const [, setPrivacyRevision] = useState(0);

  useEffect(() => subscribePrivacySession(() => {
    setPrivacyRevision(revision => revision + 1);
  }), []);

  // 未解锁的私密票据需要先前往隐私箱解锁
  const requirePrivacyUnlock = (item: LocalTicket): boolean =>
    item.isPrivate && !isPrivacySessionUnlocked();

  const promptUnlock = () => {
    setUnlockPromptVisible(true);
  };

  // 获取回收站数据
  const fetchDeletedTickets = useCallback(async () => {
    try {
      setDeletedTickets(await localTicketService.getTrashedTickets());
    } catch (error) {
      console.error('获取回收站失败:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      fetchDeletedTickets();
    }, [fetchDeletedTickets])
  );

  // 恢复票据
  const handleRestore = async (item: LocalTicket) => {
    if (requirePrivacyUnlock(item)) {
      promptUnlock();
      return;
    }
    try {
      setActioningId(item.id);
      if (await localTicketService.restoreTicket(item.id)) {
        Toast.show({ type: 'success', text1: t("恢复成功") });
        fetchDeletedTickets();
      } else {
        Toast.show({ type: 'error', text1: t("恢复失败") });
      }
    } catch (error) {
      Toast.show({ type: 'error', text1: t("恢复失败") });
    } finally {
      setActioningId(null);
    }
  };

  // 彻底删除
  const handlePermanentDelete = (item: LocalTicket) => {
    if (requirePrivacyUnlock(item)) {
      promptUnlock();
      return;
    }
    setPendingDelete(item);
  };

  const confirmPermanentDelete = async () => {
    const item = pendingDelete;
    setPendingDelete(null);
    if (!item) return;
    try {
      setActioningId(item.id);
      if (await localTicketService.permanentlyDeleteTicket(item.id)) {
        Toast.show({ type: 'success', text1: t("已彻底删除") });
        fetchDeletedTickets();
      } else {
        Toast.show({ type: 'error', text1: t("删除失败") });
      }
    } catch (error) {
      Toast.show({ type: 'error', text1: t("删除失败") });
    } finally {
      setActioningId(null);
    }
  };

  // 格式化删除时间
  const formatDeletedAt = (dateStr?: string) => {
    const date = dateStr ? new Date(dateStr) : null;
    // 旧数据可能缺少或带有非法时间戳，避免渲染出 Invalid Date。
    if (!date || Number.isNaN(date.getTime())) return t("删除时间未知");
    const now = new Date();
    const diffDays = Math.floor((now.getTime() - date.getTime()) / (1000 * 60 * 60 * 24));

    if (diffDays === 0) return t("今天删除");
    if (diffDays === 1) return t("昨天删除");
    if (diffDays < 7) return t("{count}天前删除", { count: diffDays });
    return t("{date}删除", { date: formatDate(date, { month: 'numeric', day: 'numeric' }) });
  };

  const renderTicketItem = ({ item }: { item: LocalTicket }) => {
    const locked = requirePrivacyUnlock(item);
    const busy = actioningId === item.id;
    return (
      <View style={styles.ticketCard}>
        <View style={styles.ticketContent}>
          {locked || (item.images[0] && item.images[0].localPath.endsWith('.enc')) ? (
            <View style={styles.thumbnail}>
              <FontAwesome6 name="lock" size={IconSize.lg} color={theme.textMuted} />
            </View>
          ) : item.images[0] ? (
            <Image
              source={{ uri: localTicketService.getTicketImageUri(item.id, item.images[0].thumbnailPath || item.images[0].localPath, 'trash') }}
              style={styles.thumbnail}
              contentFit="cover"
            />
          ) : (
            <View style={styles.thumbnail}>
              <FontAwesome6 name="ticket" size={IconSize.lg} color={theme.textMuted} />
            </View>
          )}
          <View style={styles.ticketInfo}>
            <ThemedText variant="bodyMedium" color={theme.textPrimary} numberOfLines={1}>
              {locked ? t("私密票据") : (item.title || t("无标题票据"))}
            </ThemedText>
            <View style={styles.ticketMeta}>
              <FontAwesome6 name="clock" size={IconSize.xs} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.deletedAt}>
                {locked ? t("删除时间未知，解锁后查看") : formatDeletedAt(item.trashedAt || item.updatedAt)}
              </ThemedText>
            </View>
          </View>
        </View>

        <View style={styles.actions}>
          <PressableScale
            style={[styles.actionButton, styles.actionButtonLeft]}
            onPress={() => { void handleRestore(item); }}
            disabled={busy}
            pressedScale={0.98}
            accessibilityLabel={locked ? t("解锁") : t("恢复")}
          >
            {busy ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : (
              <>
                <FontAwesome6 name={locked ? 'lock' : 'rotate-left'} size={IconSize.sm} color={theme.accent} />
                <ThemedText variant="smallMedium" color={theme.accent} style={styles.actionText}>
                  {locked ? t("解锁") : t("恢复")}
                </ThemedText>
              </>
            )}
          </PressableScale>
          <PressableScale
            style={styles.actionButton}
            onPress={() => handlePermanentDelete(item)}
            disabled={busy}
            pressedScale={0.98}
            accessibilityLabel={t("彻底删除")}
          >
            <FontAwesome6 name="trash" size={IconSize.sm} color={theme.error} />
            <ThemedText variant="smallMedium" color={theme.error} style={styles.actionText}>
              {t("彻底删除")}
            </ThemedText>
          </PressableScale>
        </View>
      </View>
    );
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("回收站")} />

      {loading ? (
        <View style={styles.skeletonContainer}>
          <TicketListSkeleton count={4} />
        </View>
      ) : deletedTickets.length === 0 ? (
        <EmptyState
          icon="trash-can"
          title={t("回收站是空的")}
          description={t("删除的票据将在这里保留30天")}
        />
      ) : (
        <>
          <FlatList
            data={deletedTickets}
            keyExtractor={(item) => item.id}
            renderItem={renderTicketItem}
            contentContainerStyle={styles.scrollContent}
          />
          <ThemedText variant="small" color={theme.textMuted} style={styles.tipText}>
            {t("回收站中的票据将在30天后自动清除")}
          </ThemedText>
        </>
      )}

      {/* 彻底删除确认 */}
      <ConfirmDialog
        visible={pendingDelete !== null}
        title={t("彻底删除票据")}
        message={t("票据和附件将从此设备永久移除。")}
        confirmLabel={t("彻底删除")}
        cancelLabel={t("取消")}
        destructive
        onConfirm={() => { void confirmPermanentDelete(); }}
        onCancel={() => setPendingDelete(null)}
      />

      {/* 私密票据需先解锁 */}
      <ConfirmDialog
        visible={unlockPromptVisible}
        title={t("请先解锁隐私箱")}
        message={t("恢复或彻底删除私密票据前，请先前往隐私箱完成解锁。")}
        confirmLabel={t("去解锁")}
        cancelLabel={t("取消")}
        onConfirm={() => {
          setUnlockPromptVisible(false);
          router.push('/privacy-box');
        }}
        onCancel={() => setUnlockPromptVisible(false)}
      />
    </Screen>
  );
}
