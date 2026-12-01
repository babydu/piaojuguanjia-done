import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect } from 'react';
import { useFocusEffect, useRouter } from 'expo-router';
import {
  ScrollView,
  TouchableOpacity,
  View,
  FlatList,
  ActivityIndicator,
  Alert,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import AppHeader from '@/components/AppHeader';
import { Image } from 'expo-image';
import { Spacing } from '@/constants/theme';
import { localTicketService, type LocalTicket } from '@/services/local-storage';
import { isPrivacySessionUnlocked, subscribePrivacySession } from '@/services/security/PrivacySession';
import { createStyles } from './styles';

export default function RecycleBinScreen() {
  const { t, formatDate } = useI18n();
  const { theme, isDark } = useTheme();
  const router = useRouter();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [deletedTickets, setDeletedTickets] = useState<LocalTicket[]>([]);
  const [loading, setLoading] = useState(true);
  const [actioningId, setActioningId] = useState<string | null>(null);
  const [, setPrivacyRevision] = useState(0);

  useEffect(() => subscribePrivacySession(() => {
    setPrivacyRevision(revision => revision + 1);
  }), []);

  // 未解锁的私密票据需要先前往隐私箱解锁
  const requirePrivacyUnlock = (item: LocalTicket): boolean =>
    item.isPrivate && !isPrivacySessionUnlocked();

  const promptUnlock = (item: LocalTicket) => {
    Alert.alert(
      t("请先解锁隐私箱"),
      t("恢复或彻底删除私密票据前，请先前往隐私箱完成解锁。"),
      [
        { text: t("取消"), style: 'cancel' },
        { text: t("去解锁"), onPress: () => router.push('/privacy-box') },
      ]
    );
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
      promptUnlock(item);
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
  const handlePermanentDelete = async (item: LocalTicket) => {
    if (requirePrivacyUnlock(item)) {
      promptUnlock(item);
      return;
    }
    Alert.alert(t("彻底删除票据"), t("票据和附件将从此设备永久移除。"), [
      { text: t("取消"), style: 'cancel' },
      {
        text: t("彻底删除"),
        style: 'destructive',
        onPress: async () => {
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
        },
      },
    ]);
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
    return (
    <View style={styles.ticketCard}>
      <View style={styles.ticketContent}>
        {locked || (item.images[0] && item.images[0].localPath.endsWith('.enc')) ? (
          <View style={styles.thumbnail}>
            <FontAwesome6 name="lock" size={24} color={theme.textMuted} />
          </View>
        ) : item.images[0] ? (
          <Image
            source={{ uri: localTicketService.getTicketImageUri(item.id, item.images[0].thumbnailPath || item.images[0].localPath, 'trash') }}
            style={styles.thumbnail}
            contentFit="cover"
          />
        ) : (
          <View style={styles.thumbnail}>
            <FontAwesome6 name="ticket" size={24} color={theme.textMuted} />
          </View>
        )}
        <View style={styles.ticketInfo}>
          <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.ticketTitle}>
            {locked ? t("私密票据") : (item.title || t("无标题票据"))}
          </ThemedText>
          <View style={styles.ticketMeta}>
            <FontAwesome6 name="clock" size={12} color={theme.textMuted} />
            <ThemedText variant="small" color={theme.textMuted} style={styles.deletedAt}>
              {locked ? t("删除时间未知，解锁后查看") : formatDeletedAt(item.trashedAt || item.updatedAt)}
            </ThemedText>
          </View>
        </View>
      </View>
      
      <View style={styles.actions}>
        <TouchableOpacity 
          style={[styles.actionButton, styles.actionButtonLeft]}
          onPress={() => handleRestore(item)}
          disabled={actioningId === item.id}
        >
          <FontAwesome6 name={locked ? 'lock' : 'rotate-left'} size={14} color={theme.primary} />
          <ThemedText variant="smallMedium" style={[styles.actionText, styles.restoreText]}>
            {locked ? t("解锁") : t("恢复")}
          </ThemedText>
        </TouchableOpacity>
        <TouchableOpacity 
          style={styles.actionButton}
          onPress={() => handlePermanentDelete(item)}
          disabled={actioningId === item.id}
        >
          <FontAwesome6 name="trash" size={14} color={theme.error} />
          <ThemedText variant="smallMedium" style={[styles.actionText, styles.deleteText]}>
            {t("彻底删除")}</ThemedText>
        </TouchableOpacity>
      </View>
    </View>
    );
  };

  if (loading) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader title={t("回收站")} />
        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
          <ActivityIndicator size="large" color={theme.primary} />
        </View>
      </Screen>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("回收站")} />

      {deletedTickets.length === 0 ? (
        <View style={styles.emptyContainer}>
          <View style={styles.emptyIcon}>
            <FontAwesome6 name="trash-can" size={32} color={theme.textMuted} />
          </View>
          <ThemedText variant="body" color={theme.textSecondary}>
            {t("回收站是空的")}</ThemedText>
          <ThemedText variant="small" color={theme.textMuted}>
            {t("删除的票据将在这里保留30天")}</ThemedText>
        </View>
      ) : (
        <>
          <FlatList
            data={deletedTickets}
            keyExtractor={(item) => item.id}
            renderItem={renderTicketItem}
            contentContainerStyle={styles.scrollContent}
          />
          <ThemedText variant="small" color={theme.textMuted} style={styles.tipText}>
            {t("回收站中的票据将在30天后自动清除")}</ThemedText>
        </>
      )}
    </Screen>
  );
}
