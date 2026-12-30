import { useI18n } from '@/contexts/I18nProvider';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, FlatList, Image, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import AppHeader from '@/components/AppHeader';
import { Button, Card, EmptyState, TextField, TicketListSkeleton } from '@/components/ui';
import { IconSize, Spacing } from '@/constants/theme';
import { LocalTicket, unifiedStorageService } from '@/services/local-storage';
import { getPrivacyPasswordStatus, verifyPrivacyPassword } from '@/services/security/PrivacyPasswordService';
import { isPrivacySessionUnlocked, lockPrivacySession, subscribePrivacySession, unlockPrivacySession } from '@/services/security/PrivacySession';
import { usePrivacyBiometricUnlock } from '@/hooks/usePrivacyBiometricUnlock';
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
  const [configError, setConfigError] = useState(false);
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

  const loadPasswordStatus = useCallback(async () => {
    setConfigError(false);
    setHasPassword(null);
    try {
      const status = await getPrivacyPasswordStatus();
      setHasPassword(status.hasPassword);
      setPasswordHint(status.hint);
    } catch {
      // 读取失败绝不能当成"尚未设置密码"：那会引导用户去覆盖已有的隐私箱密码。
      setConfigError(true);
    }
  }, []);

  useEffect(() => {
    void loadPasswordStatus();
  }, [loadPasswordStatus]);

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

  const { biometricAvailable, biometricAuthenticating, unlockWithBiometrics } = usePrivacyBiometricUnlock(() => {
    unlockPrivacySession();
    setIsUnlocked(true);
    void loadPrivateTickets();
  });
  const biometricAutoPromptedRef = useRef(false);

  // 已开启生物识别时进入锁定页自动唤起一次，取消后仍可手动点击按钮或输入密码。
  useEffect(() => {
    if (hasPassword !== true || isUnlocked || !biometricAvailable || biometricAutoPromptedRef.current) return;
    biometricAutoPromptedRef.current = true;
    void unlockWithBiometrics();
  }, [hasPassword, isUnlocked, biometricAvailable, unlockWithBiometrics]);

  const screenProps = {
    backgroundColor: theme.backgroundRoot,
    statusBarStyle: (isDark ? 'light' : 'dark') as 'light' | 'dark',
  };

  if (configError) {
    return (
      <Screen {...screenProps}>
        <AppHeader title={t("隐私箱")} />
        <View style={styles.container}>
          <EmptyState
            icon="triangle-exclamation"
            title={t("无法读取隐私箱配置")}
            description={t("请稍后重试")}
            actionLabel={t("重试")}
            onAction={() => { void loadPasswordStatus(); }}
          />
        </View>
      </Screen>
    );
  }

  if (hasPassword === null) {
    return (
      <Screen {...screenProps}>
        <AppHeader title={t("隐私箱")} />
        <View style={styles.container}>
          <ActivityIndicator color={theme.accent} />
        </View>
      </Screen>
    );
  }

  if (!hasPassword) {
    return (
      <Screen {...screenProps}>
        <AppHeader title={t("隐私箱")} />
        <View style={styles.container}>
          <View style={styles.lockIcon}>
            <FontAwesome6 name="lock" size={IconSize["2xl"]} color={theme.accent} />
          </View>
          <ThemedText variant="h4" color={theme.textPrimary} style={styles.title}>{t("请先设置隐私箱密码")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary} style={styles.desc}>{t("密码仅保存在当前设备。")}</ThemedText>
          <Button
            label={t("设置密码")}
            onPress={() => router.push('/privacy-password')}
            size="lg"
            fullWidth
          />
        </View>
      </Screen>
    );
  }

  if (!isUnlocked) {
    return (
      <Screen {...screenProps}>
        <AppHeader title={t("隐私箱")} />
        <View style={styles.container}>
          <View style={styles.lockIcon}>
            <FontAwesome6 name="lock" size={IconSize["2xl"]} color={theme.accent} />
          </View>
          <ThemedText variant="h4" color={theme.textPrimary} style={styles.title}>{t("隐私箱已锁定")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary} style={styles.desc}>{t("请输入密码解锁隐私箱")}</ThemedText>
          <TextField
            value={password}
            onChangeText={setPassword}
            placeholder={t("请输入密码")}
            secureTextEntry
            onSubmitEditing={() => { void handleVerify(); }}
            style={styles.field}
          />
          {passwordHint ? (
            <View style={styles.hintBox}>
              <FontAwesome6 name="lightbulb" size={IconSize.sm} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.hintText}>{t("提示：")}{passwordHint}</ThemedText>
            </View>
          ) : null}
          <Button
            label={t("解锁")}
            onPress={() => { void handleVerify(); }}
            loading={verifying}
            size="lg"
            fullWidth
          />
          {biometricAvailable ? (
            <Button
              label={t("使用生物识别解锁")}
              icon="fingerprint"
              variant="secondary"
              onPress={() => { void unlockWithBiometrics(); }}
              loading={biometricAuthenticating}
              disabled={verifying}
              size="lg"
              fullWidth
              style={styles.biometricButton}
            />
          ) : null}
        </View>
      </Screen>
    );
  }

  return (
    <Screen {...screenProps}>
      <AppHeader title={t("隐私箱")} />
      <ThemedView level="root" style={styles.scrollContent}>
        {loadingTickets ? (
          <TicketListSkeleton count={4} />
        ) : (
          <FlatList
            data={privateTickets}
            keyExtractor={(item) => item.id}
            contentContainerStyle={styles.listContent}
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={<EmptyState icon="box-archive" title={t("暂无私密票据")} />}
            renderItem={({ item }) => (
              <Card
                padding={Spacing.md}
                style={styles.ticketCard}
                onPress={() => router.push('/ticket-detail', { id: item.id })}
                accessibilityLabel={item.title}
              >
                <View style={styles.ticketContent}>
                  {item.thumbnailUri ? <Image source={{ uri: item.thumbnailUri }} style={styles.ticketImage} /> : null}
                  <View style={styles.ticketInfo}>
                    <ThemedText variant="body" color={theme.textPrimary} numberOfLines={1}>{item.title}</ThemedText>
                    {item.ticketDate ? <ThemedText variant="small" color={theme.textSecondary}>{item.ticketDate}</ThemedText> : null}
                  </View>
                  <FontAwesome6 name="chevron-right" size={IconSize.sm} color={theme.textMuted} />
                </View>
              </Card>
            )}
          />
        )}
      </ThemedView>
    </Screen>
  );
}
