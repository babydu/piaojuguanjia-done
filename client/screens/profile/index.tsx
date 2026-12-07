import { useI18n } from '@/contexts/I18nProvider';
import React, { useMemo, useState, useCallback } from 'react';
import {
  ScrollView,
  View,
  Image,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { FontAwesome6 } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import * as Crypto from 'expo-crypto';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useAuth } from '@/contexts/AuthContext';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { useFocusEffect } from 'expo-router';
import AppHeader from '@/components/AppHeader';
import { BorderRadius, IconSize, Spacing } from '@/constants/theme';
import { PRESET_AVATARS, isPresetAvatar, resolvePresetAvatar } from '@/constants/avatars';
import { unifiedStorageService } from '@/services/local-storage';
import { MotionModal, PressableScale } from '@/components/Motion';
import { Button, Card, ListRow, Skeleton } from '@/components/ui';
import { createStyles } from './styles';

interface Stats {
  ticketCount: number;
  imageCount: number;
  ocrCount: number;
  storageUsed: number;
  memberLevel: string;
}

const MAX_AVATAR_BYTES = 5 * 1024 * 1024;

export default function ProfileScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const insets = useSafeAreaInsets();
  const { user, updateUser } = useAuth();

  const [stats, setStats] = useState<Stats | null>(null);
  const [isLoadingStats, setIsLoadingStats] = useState(true);
  const [avatarValue, setAvatarValue] = useState(user?.avatar);
  const [avatarModalVisible, setAvatarModalVisible] = useState(false);
  const [isSavingAvatar, setIsSavingAvatar] = useState(false);

  const loadAvatar = useCallback(async () => {
    try {
      const settings = await unifiedStorageService.getSettings();
      setAvatarValue(settings.avatar);
    } catch (error) {
      console.error('加载头像失败:', error);
    }
  }, []);

  // 加载统计数据
  const loadStats = useCallback(async () => {
    try {
      const [storage, tickets] = await Promise.all([
        unifiedStorageService.getStorageStats(),
        unifiedStorageService.getTickets(),
      ]);
      // 索引已带 hasOcr 时直接计数，不再为每张票据读盘；只有旧索引项才回退到逐张读取。
      const legacyItems = tickets.filter(ticket => ticket.hasOcr === undefined);
      const legacyDetails = legacyItems.length
        ? await Promise.all(legacyItems.map(ticket => unifiedStorageService.getTicket(ticket.id)))
        : [];
      const ocrCount = tickets.filter(ticket => ticket.hasOcr === true).length
        + legacyDetails.filter(ticket => ticket?.ocrText?.trim()).length;
      setStats({
        ticketCount: storage.ticketCount,
        imageCount: storage.totalImages,
        ocrCount,
        storageUsed: storage.estimatedSize,
        memberLevel: 'free',
      });
    } catch (error) {
      console.error('加载统计数据失败:', error);
    } finally {
      setIsLoadingStats(false);
    }
  }, []);

  // 页面获得焦点时刷新
  useFocusEffect(
    useCallback(() => {
      loadStats();
      loadAvatar();
    }, [loadAvatar, loadStats])
  );

  const formatBytes = (bytes: number) => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
  };

  const saveAvatar = async (value: string): Promise<boolean> => {
    setIsSavingAvatar(true);
    try {
      await unifiedStorageService.updateSettings({ avatar: value });
      updateUser({ avatar: value });
      setAvatarValue(value);
      setAvatarModalVisible(false);
      Toast.show({ type: 'success', text1: t("头像已更新"), text2: t("头像仅保存在当前设备") });
      return true;
    } catch (error) {
      console.error('保存头像失败:', error);
      Toast.show({ type: 'error', text1: t("头像保存失败"), text2: t("请稍后重试") });
      return false;
    } finally {
      setIsSavingAvatar(false);
    }
  };

  const handlePickAvatar = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Toast.show({ type: 'info', text1: t("需要相册权限"), text2: t("允许访问相册后才能选择头像") });
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 0.85,
      base64: true,
      exif: false,
    });
    if (result.canceled || !result.assets[0]) return;

    const asset = result.assets[0];
    const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (asset.mimeType && !allowedMimeTypes.includes(asset.mimeType)) {
      Toast.show({ type: 'error', text1: t("图片格式不支持"), text2: t("请选择 JPG、PNG 或 WebP 图片") });
      return;
    }

    try {
      const fileInfo = await FileSystem.getInfoAsync(asset.uri);
      const fileSize = asset.fileSize ?? (fileInfo.exists && 'size' in fileInfo ? fileInfo.size : undefined);
      if (typeof fileSize !== 'number' || fileSize > MAX_AVATAR_BYTES) {
        Toast.show({ type: 'error', text1: t("图片过大"), text2: t("头像图片大小不能超过 5 MiB") });
        return;
      }
      const documentDirectory = (FileSystem as typeof FileSystem & { documentDirectory?: string }).documentDirectory;
      if (!documentDirectory) {
        if (!asset.base64 || !asset.mimeType) throw new Error(t("本地目录不可用"));
        await saveAvatar(`data:${asset.mimeType};base64,${asset.base64}`);
        return;
      }
      const avatarDirectory = `${documentDirectory}profile/`;
      await FileSystem.makeDirectoryAsync(avatarDirectory, { intermediates: true });
      const currentSettings = await unifiedStorageService.getSettings();
      const previousAvatar = currentSettings.avatar;
      const extension = asset.mimeType === 'image/png' ? 'png' : asset.mimeType === 'image/webp' ? 'webp' : 'jpg';
      const destination = `${avatarDirectory}avatar-${Crypto.randomUUID()}.${extension}`;
      await FileSystem.copyAsync({ from: asset.uri, to: destination });
      try {
        if (!await saveAvatar(destination)) {
          await FileSystem.deleteAsync(destination, { idempotent: true }).catch(() => undefined);
          return;
        }
      } catch (error) {
        await FileSystem.deleteAsync(destination, { idempotent: true }).catch(() => undefined);
        throw error;
      }
      // 新头像已持久化后再删除旧自定义文件，避免失败时丢失当前头像。
      if (previousAvatar?.startsWith(avatarDirectory) && previousAvatar !== destination) {
        await FileSystem.deleteAsync(previousAvatar, { idempotent: true }).catch(() => undefined);
      }
    } catch (error) {
      console.error('处理头像图片失败:', error);
      Toast.show({ type: 'error', text1: t("头像处理失败"), text2: t("请重新选择图片") });
    }
  };

  const renderAvatar = () => {
    if (isPresetAvatar(avatarValue)) {
      const preset = resolvePresetAvatar(avatarValue);
      return (
        <View style={[styles.avatar, { backgroundColor: `${preset.color}25` }]}>
          <FontAwesome6 name={preset.icon as never} size={40} color={preset.color} />
        </View>
      );
    }
    if (avatarValue) return <Image source={{ uri: avatarValue }} style={styles.avatarImage} />;
    return (
      <View style={styles.avatar}>
        <FontAwesome6 name="user" size={40} color={theme.textMuted} />
      </View>
    );
  };

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top']}
      style={{ paddingBottom: insets.bottom }}
    >
      <AppHeader title={t("个人中心")} />

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* Header */}
        <View style={styles.header}>
          <View style={styles.headerContent}>
            <PressableScale
              style={styles.avatarContainer}
              onPress={() => setAvatarModalVisible(true)}
              accessibilityRole="button"
              accessibilityLabel={t("选择头像")}
            >
              {renderAvatar()}
              <View style={styles.avatarEditBadge}>
                <FontAwesome6 name="camera" size={IconSize.xs} color={theme.onAccent} />
              </View>
            </PressableScale>
            <ThemedText variant="h4" color={theme.onAccent} style={styles.phoneText}>
              {t("本机资料")}
            </ThemedText>
            <View style={styles.memberBadge}>
              <ThemedText variant="captionMedium" color={theme.onAccent}>
                {t("个人版")}
              </ThemedText>
            </View>
          </View>
        </View>

        {/* Stats Cards */}
        <View style={styles.statsSection}>
          <ThemedText variant="sectionTitle" color={theme.textSecondary} style={styles.sectionTitle}>
            {t("数据统计")}
          </ThemedText>

          <View style={styles.statsGrid}>
            {isLoadingStats ? (
              [0, 1, 2].map(index => (
                <Card key={index} padding={Spacing.md} style={styles.statCard}>
                  <Skeleton width={44} height={44} radius={BorderRadius.md} />
                  <Skeleton width="56%" height={22} style={styles.statSkeletonValue} />
                  <Skeleton width="44%" height={12} />
                </Card>
              ))
            ) : (
              <>
                <Card padding={Spacing.md} style={styles.statCard}>
                  <View style={[styles.statIcon, { backgroundColor: theme.accentSoft }]}>
                    <FontAwesome6 name="ticket" size={IconSize.lg} color={theme.accent} />
                  </View>
                  <ThemedText variant="h3" color={theme.textPrimary}>
                    {stats?.ticketCount || 0}
                  </ThemedText>
                  <ThemedText variant="small" color={theme.textMuted}>{t("票据数量")}</ThemedText>
                </Card>

                <Card padding={Spacing.md} style={styles.statCard}>
                  <View style={[styles.statIcon, { backgroundColor: theme.successSoft }]}>
                    <FontAwesome6 name="images" size={IconSize.lg} color={theme.success} />
                  </View>
                  <ThemedText variant="h3" color={theme.textPrimary}>
                    {stats?.imageCount || 0}
                  </ThemedText>
                  <ThemedText variant="small" color={theme.textMuted}>{t("图片数量")}</ThemedText>
                </Card>

                <Card padding={Spacing.md} style={styles.statCard}>
                  <View style={[styles.statIcon, { backgroundColor: theme.warningSoft }]}>
                    <FontAwesome6 name="wand-magic-sparkles" size={IconSize.lg} color={theme.warning} />
                  </View>
                  <ThemedText variant="h3" color={theme.textPrimary}>
                    {stats?.ocrCount || 0}
                  </ThemedText>
                  <ThemedText variant="small" color={theme.textMuted}>{t("OCR识别")}</ThemedText>
                </Card>
              </>
            )}
          </View>
        </View>

        {/* Storage Card */}
        <Card style={styles.storageCard}>
          <View style={styles.storageHeader}>
            <View style={styles.storageTitleRow}>
              <View style={[styles.storageIcon, { backgroundColor: theme.accentSoft }]}>
                <FontAwesome6 name="hard-drive" size={IconSize.sm} color={theme.accent} />
              </View>
              <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.storageTitle}>
                {t("存储空间")}
              </ThemedText>
            </View>
            <ThemedText variant="small" color={theme.textMuted} style={styles.storageUsage}>
              {t("已占用 {size}", { size: formatBytes(stats?.storageUsed || 0) })}
            </ThemedText>
          </View>
        </Card>

        {/* Menu Section */}
        <View style={styles.menuSection}>
          <ThemedText variant="sectionTitle" color={theme.textSecondary} style={styles.menuTitle}>
            {t("应用设置")}
          </ThemedText>

          <Card padding={0} style={styles.menuCard}>
            <ListRow
              icon="gear"
              iconColor={theme.accent}
              title={t("设置")}
              onPress={() => router.push('/settings')}
              style={styles.menuRow}
            />
            <ListRow
              icon="lock"
              iconColor={theme.accent}
              title={t("隐私箱")}
              onPress={() => router.push('/privacy-box')}
              style={styles.menuRow}
              last
            />
          </Card>
        </View>

      </ScrollView>

      <MotionModal
        visible={avatarModalVisible}
        onRequestClose={() => {
          if (!isSavingAvatar) setAvatarModalVisible(false);
        }}
        panelStyle={[styles.avatarModal, { backgroundColor: theme.surfaceRaised }]}
      >
        <View style={styles.avatarModalHeader}>
          <ThemedText variant="h4" color={theme.textPrimary}>{t("选择头像")}</ThemedText>
          <PressableScale
            onPress={() => setAvatarModalVisible(false)}
            disabled={isSavingAvatar}
            accessibilityLabel={t("关闭弹窗")}
            style={styles.avatarModalClose}
          >
            <FontAwesome6 name="xmark" size={IconSize.md} color={theme.textMuted} />
          </PressableScale>
        </View>
        <Button
          label={t("从相册上传")}
          icon="image"
          onPress={handlePickAvatar}
          loading={isSavingAvatar}
          fullWidth
        />
        <ThemedText variant="smallMedium" color={theme.textSecondary} style={styles.presetTitle}>
          {t("选择预设卡通头像")}
        </ThemedText>
        <View style={styles.presetGrid}>
          {PRESET_AVATARS.map(preset => {
            const value = `preset:${preset.id}`;
            const selected = avatarValue === value;
            return (
              <PressableScale
                key={preset.id}
                style={[styles.presetItem, selected && styles.presetItemSelected]}
                onPress={() => saveAvatar(value)}
                disabled={isSavingAvatar}
                pressedScale={0.97}
                accessibilityRole="button"
                accessibilityState={{ selected }}
                accessibilityLabel={t(preset.label)}
              >
                <View style={[styles.presetAvatar, { backgroundColor: `${preset.color}25` }]}>
                  <FontAwesome6 name={preset.icon as never} size={28} color={preset.color} />
                </View>
                <ThemedText variant="caption" color={theme.textSecondary}>{t(preset.label)}</ThemedText>
              </PressableScale>
            );
          })}
        </View>
        <ThemedText variant="caption" color={theme.textMuted} style={styles.avatarPrivacyHint}>
          {t("自定义图片仅保存到当前设备，最大 5 MiB")}
        </ThemedText>
      </MotionModal>
    </Screen>
  );
}
