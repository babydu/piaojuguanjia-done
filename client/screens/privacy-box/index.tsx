import { useI18n } from '@/contexts/I18nProvider';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, Image, TextInput, TouchableOpacity, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import AppHeader from '@/components/AppHeader';
import { LocalTicket, unifiedStorageService } from '@/services/local-storage';
import { getPrivacyPasswordStatus, verifyPrivacyPassword } from '@/services/security/PrivacyPasswordService';
import { isPrivacySessionUnlocked, lockPrivacySession, subscribePrivacySession, unlockPrivacySession } from '@/services/security/PrivacySession';
import { localTicketService } from '@/services/local-storage/LocalTicketService';
import { createStyles } from './styles';

interface PrivateTicketItem {
  id: string;
  title: string;
  ticketDate?: string;
  tags: string[];
  thumbnailUri?: string;
}

export default function PrivacyBoxScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [hasPassword, setHasPassword] = useState<boolean | null>(null);
  const [password, setPassword] = useState('');
  const [passwordHint, setPasswordHint] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [loadingTickets, setLoadingTickets] = useState(false);
  const [privateTickets, setPrivateTickets] = useState<PrivateTicketItem[]>([]);

  useEffect(() => {
    const clearSensitiveState = () => {
      setIsUnlocked(false);
      setPrivateTickets([]);
      setPassword('');
    };
    const unsubscribe = subscribePrivacySession(unlocked => {
      if (!unlocked) clearSensitiveState();
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') {
        lockPrivacySession();
        clearSensitiveState();
      }
    });
    return () => {
      subscription.remove();
      unsubscribe();
      lockPrivacySession();
    };
  }, []);

  useEffect(() => {
    getPrivacyPasswordStatus()
      .then((status) => {
        setHasPassword(status.hasPassword);
        setPasswordHint(status.hint);
      })
      .catch(() => {
        setHasPassword(false);
        Toast.show({ type: 'error', text1: t("无法读取隐私箱配置") });
      });
  }, [t]);

  const loadPrivateTickets = async () => {
    setLoadingTickets(true);
    try {
      const index = await unifiedStorageService.getTickets();
      // 先按索引 isPrivate 过滤，避免为非私密票据读取/解密元数据
      const privateItems = index.filter((item) => item.isPrivate);
      const tickets = await Promise.all(privateItems.map((item) => unifiedStorageService.getTicket(item.id)));
      const items = await Promise.all(tickets
        .filter((ticket): ticket is LocalTicket => Boolean(ticket?.isPrivate && 'localPath' in ticket))
        .map(async (ticket) => ({
          id: ticket.id,
          title: ticket.title,
          ticketDate: ticket.ticketDate,
          tags: ticket.tags,
          thumbnailUri: ticket.images[0]
            ? await localTicketService.resolveTicketImageUri(ticket.id, ticket.images[0].thumbnailPath || ticket.images[0].localPath)
            : undefined,
        })));
      if (isPrivacySessionUnlocked()) setPrivateTickets(items);
    } catch {
      Toast.show({ type: 'error', text1: t("无法读取本地私密票据") });
    } finally {
      setLoadingTickets(false);
    }
  };

  // 会话可能已在票据详情等页面解锁，进入隐私箱时直接复用，避免重复索要密码。
  useEffect(() => {
    if (isPrivacySessionUnlocked()) {
      setIsUnlocked(true);
      void loadPrivateTickets();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleVerify = async () => {
    if (!password) {
      Toast.show({ type: 'error', text1: t("请输入密码") });
      return;
    }
    setVerifying(true);
    try {
      if (!(await verifyPrivacyPassword(password))) {
        Toast.show({ type: 'error', text1: t("密码错误") });
        return;
      }
      setPassword('');
       unlockPrivacySession();
       setIsUnlocked(true);
      await loadPrivateTickets();
    } catch {
      Toast.show({ type: 'error', text1: t("无法验证隐私箱密码") });
    } finally {
      setVerifying(false);
    }
  };

  if (hasPassword === null) {
    return <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}><AppHeader title={t("隐私箱")} /><View style={styles.emptyContainer}><ActivityIndicator color={theme.primary} /></View></Screen>;
  }

  if (!hasPassword) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader title={t("隐私箱")} />
        <View style={styles.container}>
          <View style={styles.lockIcon}><FontAwesome6 name="lock" size={32} color={theme.primary} /></View>
          <ThemedText variant="h4" color={theme.textPrimary} style={styles.title}>{t("请先设置隐私箱密码")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary} style={styles.desc}>{t("密码仅保存在当前设备。")}</ThemedText>
          <TouchableOpacity style={styles.button} onPress={() => router.push('/privacy-password')}><ThemedText style={styles.buttonText}>{t("设置密码")}</ThemedText></TouchableOpacity>
        </View>
      </Screen>
    );
  }

  if (!isUnlocked) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader title={t("隐私箱")} />
        <View style={styles.container}>
          <View style={styles.lockIcon}><FontAwesome6 name="lock" size={32} color={theme.primary} /></View>
          <ThemedText variant="h4" color={theme.textPrimary} style={styles.title}>{t("隐私箱已锁定")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary} style={styles.desc}>{t("请输入密码解锁隐私箱")}</ThemedText>
          <View style={styles.inputContainer}><TextInput style={styles.input} placeholder={t("请输入密码")} placeholderTextColor={theme.textMuted} secureTextEntry value={password} onChangeText={setPassword} onSubmitEditing={handleVerify} /></View>
          {passwordHint && <View style={styles.hintBox}><FontAwesome6 name="lightbulb" size={14} color={theme.textMuted} /><ThemedText variant="small" color={theme.textMuted} style={styles.hintText}>{t("提示：")}{passwordHint}</ThemedText></View>}
          <TouchableOpacity style={styles.button} onPress={handleVerify} disabled={verifying}>{verifying ? <ActivityIndicator color={theme.buttonPrimaryText} /> : <ThemedText style={styles.buttonText}>{t("解锁")}</ThemedText>}</TouchableOpacity>
        </View>
      </Screen>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("隐私箱")} />
      <ThemedView level="root" style={styles.scrollContent}>
        {loadingTickets ? <View style={styles.emptyContainer}><ActivityIndicator size="large" color={theme.primary} /></View> : (
          <FlatList
            data={privateTickets}
            keyExtractor={(item) => item.id}
            contentContainerStyle={privateTickets.length ? styles.listContent : styles.emptyContainer}
            ListEmptyComponent={<><FontAwesome6 name="box-archive" size={48} color={theme.textMuted} /><ThemedText variant="body" color={theme.textMuted} style={styles.emptyText}>{t("暂无私密票据")}</ThemedText></>}
            renderItem={({ item }) => <TouchableOpacity style={styles.ticketCard} onPress={() => router.push('/ticket-detail', { id: item.id })}><View style={styles.ticketContent}>{item.thumbnailUri && <Image source={{ uri: item.thumbnailUri }} style={styles.ticketImage} />}<View style={styles.ticketInfo}><ThemedText variant="body" color={theme.textPrimary} numberOfLines={1}>{item.title}</ThemedText>{item.ticketDate && <ThemedText variant="small" color={theme.textSecondary}>{item.ticketDate}</ThemedText>}</View><FontAwesome6 name="chevron-right" size={16} color={theme.textMuted} /></View></TouchableOpacity>}
          />
        )}
      </ThemedView>
    </Screen>
  );
}
