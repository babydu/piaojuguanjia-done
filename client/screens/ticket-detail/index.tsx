import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  ScrollView,
  TouchableOpacity,
  View,
  ActivityIndicator,
  FlatList,
  Dimensions,
  Modal,
  Alert,
  Pressable,
  TextInput,
  Keyboard,
  AppState,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { Image } from 'expo-image';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { runOnJS, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';
import AppHeader from '@/components/AppHeader';
import { Button } from '@/components/ui';
import { Spacing, BorderRadius } from '@/constants/theme';
import Toast from 'react-native-toast-message';
import { unifiedStorageService, LocalTicket } from '@/services/local-storage';
import { getPrivacyPasswordStatus, verifyPrivacyPassword } from '@/services/security/PrivacyPasswordService';
import { isPrivacySessionUnlocked, subscribePrivacySession, unlockPrivacySession } from '@/services/security/PrivacySession';
import { usePrivacyBiometricUnlock } from '@/hooks/usePrivacyBiometricUnlock';
import { createStyles } from './styles';
import { parseLocalDate } from '@/utils/dateParser';
import { TicketStructuredFieldsView } from '@/components/ticket-fields/TicketStructuredFieldsView';
import type { TicketCustomFieldValues, TicketFieldDefinition } from '@/services/ticket-fields/ticketFields';

const SCREEN_WIDTH = Dimensions.get('window').width;
const IMAGE_WIDTH = SCREEN_WIDTH - 32; // 减去左右边距
const SCREEN_HEIGHT = Dimensions.get('window').height;

interface TicketImage {
  id: string;
  url: string;
  thumbnailUrl?: string;
  sortOrder: number;
}

interface Ticket {
  id: string;
  title: string;
  summary?: string | null;
  ocrText: string | null;
  collectionId: string | null;
  location: string | null;
  notes: string | null;
  ticketDate?: string | null;
  expiryDate?: string | null;
  amount?: string;
  currency?: string;
  customFields?: TicketCustomFieldValues;
  isPrivate: boolean;
  createdAt: string;
  images: TicketImage[];
  tags: Array<{
    id: string;
    name: string;
  }>;
  collection?: {
    id: string;
    name: string;
  };
  // 本地票据标识
  isLocal?: boolean;
}

/** 灯箱内可缩放图片：双指捏合缩放、拖动平移、双击放大/复位 */
function ZoomableImage({
  uri,
  isPrivate,
  style,
  onZoomStateChange,
}: {
  uri: string;
  isPrivate: boolean;
  style?: object;
  onZoomStateChange?: (zoomed: boolean) => void;
}) {
  const { t } = useI18n();
  const scale = useSharedValue(1);
  const savedScale = useSharedValue(1);
  const translateX = useSharedValue(0);
  const translateY = useSharedValue(0);
  const savedTranslateX = useSharedValue(0);
  const savedTranslateY = useSharedValue(0);

  const notifyZoom = (zoomed: boolean) => {
    onZoomStateChange?.(zoomed);
  };

  const resetTransform = () => {
    'worklet';
    scale.value = withTiming(1);
    savedScale.value = 1;
    translateX.value = withTiming(0);
    translateY.value = withTiming(0);
    savedTranslateX.value = 0;
    savedTranslateY.value = 0;
    if (onZoomStateChange) runOnJS(notifyZoom)(false);
  };

  const pinch = Gesture.Pinch()
    .onBegin(() => {
      savedScale.value = scale.value;
    })
    .onUpdate((event) => {
      scale.value = Math.min(Math.max(savedScale.value * event.scale, 1), 6);
    })
    .onEnd(() => {
      if (scale.value <= 1.01) {
        resetTransform();
      } else {
        savedScale.value = scale.value;
        if (onZoomStateChange) runOnJS(notifyZoom)(true);
      }
    });

  // 缩放中才接管拖动，未缩放时交给外层 FlatList 翻页
  const pan = Gesture.Pan()
    .manualActivation(true)
    .onTouchesMove((_event, stateManager) => {
      if (scale.value > 1.01) {
        stateManager.activate();
      } else {
        stateManager.fail();
      }
    })
    .onBegin(() => {
      savedTranslateX.value = translateX.value;
      savedTranslateY.value = translateY.value;
    })
    .onUpdate((event) => {
      translateX.value = savedTranslateX.value + event.translationX;
      translateY.value = savedTranslateY.value + event.translationY;
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((_event, success) => {
      if (!success) return;
      if (scale.value > 1.01) {
        resetTransform();
      } else {
        scale.value = withTiming(2.5);
        savedScale.value = 2.5;
        if (onZoomStateChange) runOnJS(notifyZoom)(true);
      }
    });

  const gesture = Gesture.Simultaneous(pinch, pan, doubleTap);

  const animatedStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: translateX.value },
      { translateY: translateY.value },
      { scale: scale.value },
    ],
  }));

  return (
    <GestureDetector gesture={gesture}>
      <Animated.View style={[style, animatedStyle]}>
        <Image
          source={{ uri }}
          style={{ flex: 1 }}
          contentFit="contain"
          cachePolicy={isPrivate ? 'memory' : 'memory-disk'}
        />
      </Animated.View>
    </GestureDetector>
  );
}

export default function TicketDetailScreen() {
  const { t, formatDate } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const params = useSafeSearchParams<{ id: string }>();
  const ticketRequestRef = useRef(0);
  const backTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  // 删除成功后延时返回，让用户看清 Toast；页面卸载时取消，避免重复 pop 掉上一层页面。
  const scheduleBack = useCallback(() => {
    if (backTimerRef.current) clearTimeout(backTimerRef.current);
    backTimerRef.current = setTimeout(() => {
      backTimerRef.current = null;
      router.back();
    }, 500);
  }, [router]);

  useEffect(() => () => {
    if (backTimerRef.current) clearTimeout(backTimerRef.current);
  }, []);

  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [fieldDefinitions, setFieldDefinitions] = useState<TicketFieldDefinition[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isDeleting, setIsDeleting] = useState(false);
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [ocrExpanded, setOcrExpanded] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [imageErrors, setImageErrors] = useState<Set<string>>(new Set());

  // 隐私验证状态
  const [needPrivacyVerify, setNeedPrivacyVerify] = useState(false);
  const [privacyPassword, setPrivacyPassword] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [privacyUnlocked, setPrivacyUnlocked] = useState(isPrivacySessionUnlocked());
  const [passwordHint, setPasswordHint] = useState<string | null>(null);

  // 图片灯箱状态
  const [lightboxVisible, setLightboxVisible] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState(0);
  const [lightboxZoomed, setLightboxZoomed] = useState(false);

  const closeLightbox = () => {
    setLightboxVisible(false);
    setLightboxZoomed(false);
  };

  useEffect(() => {
    const unsubscribe = subscribePrivacySession(unlocked => {
      if (unlocked) return;
      setTicket(currentTicket => {
        if (!currentTicket?.isPrivate) return currentTicket;
        setNeedPrivacyVerify(true);
        return null;
      });
      setPrivacyUnlocked(false);
      setPrivacyPassword('');
      setLightboxVisible(false);
      setLightboxZoomed(false);
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        setTicket(currentTicket => {
          if (!currentTicket?.isPrivate) return currentTicket;
          setNeedPrivacyVerify(true);
          return null;
        });
        setPrivacyUnlocked(false);
        setPrivacyPassword('');
        setLightboxVisible(false);
        setLightboxZoomed(false);
      }
    });
    return () => {
      subscription.remove();
      unsubscribe();
    };
  }, []);

  // 聚焦时加载（编辑返回也会刷新），并忽略卸载、失焦或 ID 变化后的旧响应。
  useFocusEffect(useCallback(() => {
    let cancelled = false;
    const requestId = ++ticketRequestRef.current;
    const ticketId = params.id;
    const isCurrent = () => !cancelled && ticketRequestRef.current === requestId;

    setTicket(null);
    setNeedPrivacyVerify(false);
    setImageErrors(new Set());
    setCurrentImageIndex(0);
    setIsLoading(true);

    const fetchTicket = async () => {
      // 缺少 id 时必须先结束加载态：早退发生在 try 之外，finally 不会执行，
      // 否则页面会永久停在转圈且没有任何提示。
      if (!ticketId) {
        if (isCurrent()) setIsLoading(false);
        return;
      }

      try {
        const indexItem = (await unifiedStorageService.getTicketIndex()).tickets.find(item => item.id === ticketId);
        if (!isCurrent()) return;
        if (indexItem?.isPrivate && !privacyUnlocked && !isPrivacySessionUnlocked()) {
          setNeedPrivacyVerify(true);
          return;
        }
        const [localTicket, settings] = await Promise.all([
          unifiedStorageService.getTicket(ticketId),
          unifiedStorageService.getSettings().catch(() => null),
        ]);
        if (!isCurrent()) return;
        setFieldDefinitions(settings?.ticketFieldDefinitions ?? []);

        if (localTicket) {
          const isLocalTicket = 'localPath' in localTicket && typeof localTicket.localPath === 'string';
          if (isLocalTicket) {
            const localData = localTicket as LocalTicket;
            const ticketData: Ticket = {
              id: localData.id,
              title: localData.title,
              summary: localData.summary || null,
              ocrText: localData.ocrText || null,
              collectionId: localData.collectionId || null,
              location: localData.location || null,
              notes: localData.notes || null,
              ticketDate: localData.ticketDate || null,
              expiryDate: localData.expiryDate || null,
              amount: localData.amount,
              currency: localData.currency,
              customFields: localData.customFields,
              isPrivate: localData.isPrivate,
              createdAt: localData.createdAt,
              images: await Promise.all(localData.images.map(async img => ({
                id: img.id,
                url: await unifiedStorageService.resolveTicketImageUri(localData.id, img.localPath),
                thumbnailUrl: img.thumbnailPath
                  ? await unifiedStorageService.resolveTicketImageUri(localData.id, img.thumbnailPath)
                  : await unifiedStorageService.resolveTicketImageUri(localData.id, img.localPath),
                sortOrder: img.sortOrder,
              }))),
              tags: localData.tags.map((name, index) => ({
                id: localData.tagRefs?.[index]?.id || `legacy-tag:${encodeURIComponent(name)}`,
                name: localData.tagRefs?.[index]?.name || name,
              })),
              collection: localData.collectionName ? {
                id: localData.collectionId || '',
                name: localData.collectionName,
              } : undefined,
              isLocal: true,
            };
            if (!isCurrent()) return;

            if (ticketData.isPrivate && !privacyUnlocked && !isPrivacySessionUnlocked()) {
              setTicket(ticketData);
              setNeedPrivacyVerify(true);
            } else {
              setTicket(ticketData);
              setNeedPrivacyVerify(false);
            }
            return;
          }
        }

        Toast.show({ type: 'error', text1: tRef.current("票据不存在"), text2: tRef.current("未找到本地票据") });
      } catch (error) {
        if (!isCurrent()) return;
        console.error('获取票据详情失败:', error);
        Toast.show({ type: 'error', text1: tRef.current("加载失败"), text2: tRef.current("无法加载票据详情") });
      } finally {
        if (isCurrent()) setIsLoading(false);
      }
    };

    void fetchTicket();
    return () => {
      cancelled = true;
      if (ticketRequestRef.current === requestId) ticketRequestRef.current += 1;
    };
  }, [params.id, privacyUnlocked]));

  const completePrivacyUnlock = () => {
    unlockPrivacySession();
    setPrivacyUnlocked(true);
    setNeedPrivacyVerify(false);
    setPrivacyPassword('');
  };

  // 验证隐私密码
  const handleVerifyPrivacy = async () => {
    if (!privacyPassword) {
      Toast.show({ type: 'error', text1: t("请输入密码") });
      return;
    }

    setVerifying(true);
    try {
      const status = await getPrivacyPasswordStatus();
      if (!status.hasPassword) {
        Toast.show({ type: 'info', text1: t("请先设置隐私箱密码") });
        router.push('/privacy-password');
        return;
      }
      if (await verifyPrivacyPassword(privacyPassword)) {
        completePrivacyUnlock();
        Toast.show({ type: 'success', text1: t("验证成功") });
      } else {
        setPasswordHint(status.hint);
        Toast.show({ type: 'error', text1: t("密码错误") });
      }
    } catch (error) {
      Toast.show({ type: 'error', text1: t("无法验证隐私箱密码") });
    } finally {
      setVerifying(false);
    }
  };

  const { biometricAvailable, biometricAuthenticating, unlockWithBiometrics } = usePrivacyBiometricUnlock(() => {
    completePrivacyUnlock();
    Toast.show({ type: 'success', text1: t("验证成功") });
  });
  const biometricAutoPromptedRef = useRef(false);

  // 已开启生物识别时，打开私密票据自动唤起一次指纹/面容验证，取消后仍可输入密码。
  useEffect(() => {
    if (!needPrivacyVerify || privacyUnlocked || !biometricAvailable || biometricAutoPromptedRef.current) return;
    biometricAutoPromptedRef.current = true;
    void unlockWithBiometrics();
  }, [needPrivacyVerify, privacyUnlocked, biometricAvailable, unlockWithBiometrics]);

  const handleDeleteConfirm = async () => {
    if (!ticket || isDeleting) return;

    setIsDeleting(true);
    setShowDeleteConfirm(false);

    try {
      // 本地个人版将票据移入回收站，不执行任何云端删除。
      const deleted = await unifiedStorageService.deleteTicket(ticket.id);

      if (deleted) {
        Toast.show({
          type: 'success',
          text1: t("删除成功"),
          text2: t("票据已移至回收站"),
          position: 'top'
        });
        scheduleBack();
      } else {
        Toast.show({ type: 'error', text1: t("删除失败"), text2: t("票据不存在") });
      }
    } catch (error) {
      console.error('删除票据失败:', error);
      Toast.show({ type: 'error', text1: t("删除失败"), text2: t("请稍后重试") });
    } finally {
      setIsDeleting(false);
    }
  };

  const handleEdit = () => {
    if (!ticket) return;
    router.push('/ticket-edit', { id: ticket.id });
  };

  const formatTicketDate = (dateStr: string | null | undefined) => {
    const date = parseLocalDate(dateStr);
    return date ? formatDate(date, { year: 'numeric', month: 'numeric', day: 'numeric' }) : '';
  };

  const renderImageItem = ({ item, index }: { item: { id: string; url: string }; index: number }) => {
    const hasError = imageErrors.has(item.id);

    return (
      <TouchableOpacity
        style={styles.imageSlide}
        activeOpacity={0.9}
        onPress={() => {
          setLightboxIndex(index);
          setLightboxVisible(true);
        }}
      >
        {!hasError ? (
          <Image
            source={{ uri: item.url }}
            style={styles.previewImage}
            contentFit="contain"
            cachePolicy={ticket?.isPrivate ? "memory" : "memory-disk"}
            onError={() => {
              setImageErrors(prev => new Set(prev).add(item.id));
            }}
          />
        ) : (
          <View style={styles.imageErrorContainer}>
            <FontAwesome6 name="image" size={40} color={theme.textMuted} />
            <ThemedText variant="small" color={theme.textMuted} style={{ marginTop: Spacing.sm }}>{t("图片加载失败")}</ThemedText>
            <TouchableOpacity
              style={{ marginTop: Spacing.sm, padding: Spacing.sm }}
              onPress={() => {
                const newErrors = new Set(imageErrors);
                newErrors.delete(item.id);
                setImageErrors(newErrors);
              }}
            >
              <ThemedText variant="small" color={theme.accent}>{t("点击重试")}</ThemedText>
            </TouchableOpacity>
          </View>
        )}
        {ticket && ticket.images.length > 1 && (
          <View style={styles.imageBadge}>
            <ThemedText variant="caption" color="#FFFFFF">{index + 1}/{ticket.images.length}</ThemedText>
          </View>
        )}
      </TouchableOpacity>
    );
  };

  // 灯箱图片列表项
  const renderLightboxItem = ({ item }: { item: { id: string; url: string } }) => {
    return (
      <View style={styles.lightboxSlide}>
        <ZoomableImage
          uri={item.url}
          isPrivate={!!ticket?.isPrivate}
          style={styles.lightboxImage}
          onZoomStateChange={setLightboxZoomed}
        />
      </View>
    );
  };

  // 加载中状态
  if (isLoading) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader showBack title={t("票据详情")} />
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={theme.accent} />
        </View>
      </Screen>
    );
  }

  // 隐私票据需要验证密码
  if (needPrivacyVerify && !privacyUnlocked) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader showBack title={t("隐私票据")} />
        <View style={styles.privacyVerifyContainer}>
          <View style={styles.lockIconContainer}>
            <FontAwesome6 name="lock" size={40} color={theme.accent} />
          </View>

          <ThemedText variant="h4" color={theme.textPrimary} style={styles.privacyTitle}>
            {t("这是一个私密票据")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary} style={styles.privacyDesc}>
            {t("请输入隐私密码查看内容")}</ThemedText>

          <View style={styles.privacyInputContainer}>
            <TextInput
              style={styles.privacyInput}
              placeholder={t("请输入密码")}
              placeholderTextColor={theme.textMuted}
              secureTextEntry
              value={privacyPassword}
              onChangeText={setPrivacyPassword}
              onSubmitEditing={handleVerifyPrivacy}
            />
          </View>

          {/* 显示密码提示语 */}
          {passwordHint && (
            <View style={styles.hintBox}>
              <FontAwesome6 name="lightbulb" size={14} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={styles.hintText}>
                {t("提示：")}{passwordHint}
              </ThemedText>
            </View>
          )}

          <TouchableOpacity
            style={styles.privacyButton}
            onPress={handleVerifyPrivacy}
            disabled={verifying}
          >
            {verifying ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <ThemedText style={styles.privacyButtonText}>{t("验证")}</ThemedText>
            )}
          </TouchableOpacity>

          {biometricAvailable ? (
            <Button
              label={t("使用生物识别解锁")}
              icon="fingerprint"
              variant="secondary"
              onPress={() => { void unlockWithBiometrics(); }}
              loading={biometricAuthenticating}
              disabled={verifying}
              fullWidth
              style={{ marginTop: Spacing.md }}
            />
          ) : null}

        <TouchableOpacity
          style={styles.forgotButton}
          onPress={() => router.push('/privacy-password')}
        >
          <ThemedText variant="small" color={theme.accent}>
            {t("修改隐私箱密码")}</ThemedText>
        </TouchableOpacity>
        </View>
      </Screen>
    );
  }

  if (!ticket) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader showBack title={t("票据详情")} />
        <View style={styles.errorContainer}>
          <FontAwesome6 name="ticket" size={48} color={theme.textMuted} />
          <ThemedText variant="body" color={theme.textMuted}>{t("票据不存在")}</ThemedText>
        </View>
      </Screen>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader
        showBack
        title={ticket.title || t("票据详情")}
        rightAction={
          <View style={styles.headerActions}>
            <TouchableOpacity
              style={styles.headerBtn}
              onPress={() => router.push('/pdf-export', { ticketIds: ticket.id })}
              accessibilityRole="button"
              accessibilityLabel={t("分享与导出")}
            >
              <FontAwesome6 name="file-pdf" size={16} color={theme.textPrimary} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.headerBtn} onPress={handleEdit}>
              <FontAwesome6 name="pen" size={16} color={theme.textPrimary} />
            </TouchableOpacity>
            <TouchableOpacity style={styles.headerBtn} onPress={() => setShowDeleteConfirm(true)}>
              <FontAwesome6 name="trash" size={16} color={theme.error} />
            </TouchableOpacity>
          </View>
        }
      />

      <ScrollView style={styles.container} showsVerticalScrollIndicator={false}>
        {/* 图片区域 */}
        <View style={styles.imageSection}>
          <FlatList
            data={ticket.images}
            renderItem={renderImageItem}
            keyExtractor={item => item.id}
            horizontal
            pagingEnabled
            showsHorizontalScrollIndicator={false}
            onMomentumScrollEnd={(e) => {
              const index = Math.round(e.nativeEvent.contentOffset.x / IMAGE_WIDTH);
              setCurrentImageIndex(index);
            }}
            getItemLayout={(_, index) => ({
              length: IMAGE_WIDTH,
              offset: IMAGE_WIDTH * index,
              index,
            })}
          />

          {/* 分页指示器 */}
          {ticket.images.length > 1 && (
            <View style={styles.pagination}>
              {ticket.images.map((_, index) => (
                <View
                  key={index}
                  style={[
                    styles.dot,
                    currentImageIndex === index && styles.dotActive,
                  ]}
                />
              ))}
            </View>
          )}
        </View>

        {/* 票据信息 */}
        <View style={styles.infoSection}>
          {/* 标题和隐私标识 */}
          <View style={styles.titleRow}>
            <ThemedText variant="h3" color={theme.textPrimary} style={styles.title}>
              {ticket.title}
            </ThemedText>
            {ticket.isPrivate && (
              <View style={styles.privateBadge}>
                <FontAwesome6 name="lock" size={12} color={theme.accent} />
                <ThemedText variant="caption" color={theme.accent} style={{ marginLeft: 4 }}>{t("私密")}</ThemedText>
              </View>
            )}
          </View>

          {/* 位置 - 重要字段，紧随标题 */}
          {ticket.location && (
            <View style={styles.locationRow}>
              <FontAwesome6 name="location-dot" size={14} color={theme.textMuted} />
              <ThemedText variant="body" color={theme.textSecondary} style={styles.infoText}>
                {ticket.location}
              </ThemedText>
            </View>
          )}

          {/* 标签 */}
          {ticket.tags.length > 0 && (
            <View style={styles.tagRow}>
              {ticket.tags.map(tag => (
                <View key={tag.id} style={styles.tag}>
                  <ThemedText variant="small" color={theme.accent}>{tag.name}</ThemedText>
                </View>
              ))}
            </View>
          )}

          {/* AI总结简介 */}
          {ticket.summary && (
            <View style={styles.summarySection}>
              <View style={styles.summaryHeader}>
                <FontAwesome6 name="wand-magic-sparkles" size={14} color={theme.accent} />
                <ThemedText variant="smallMedium" color={theme.accent} style={styles.summaryLabel}>
                  {t("AI 简介")}</ThemedText>
              </View>
              <ThemedText variant="body" color={theme.textSecondary} style={styles.summaryText}>
                {ticket.summary}
              </ThemedText>
            </View>
          )}

          <TicketStructuredFieldsView
            theme={theme}
            amount={ticket.amount}
            currency={ticket.currency}
            customFields={ticket.customFields}
            definitions={fieldDefinitions}
          />

          {/* 基本信息 */}
          <View style={styles.infoGrid}>
            {ticket.ticketDate && (
              <View style={styles.infoItem}>
                <FontAwesome6 name="calendar" size={14} color={theme.textMuted} />
                <ThemedText variant="body" color={theme.textSecondary} style={styles.infoText}>
                  {formatTicketDate(ticket.ticketDate)}
                </ThemedText>
              </View>
            )}

            {ticket.expiryDate && (
              <View style={styles.infoItem}>
                <FontAwesome6 name="clock" size={14} color={theme.textMuted} />
                <ThemedText variant="body" color={theme.textSecondary} style={styles.infoText}>
                  {t("有效期至")}{formatTicketDate(ticket.expiryDate)}
                </ThemedText>
              </View>
            )}

            {ticket.collection && (
              <View style={styles.infoItem}>
                <FontAwesome6 name="folder" size={14} color={theme.textMuted} />
                <ThemedText variant="body" color={theme.textSecondary} style={styles.infoText}>
                  {ticket.collection.name}
                </ThemedText>
              </View>
            )}
          </View>

          {/* 备注 */}
          {ticket.notes && (
            <View style={styles.notesSection}>
              <ThemedText variant="smallMedium" color={theme.textMuted} style={styles.sectionLabel}>
                {t("备注")}</ThemedText>
              <ThemedText variant="body" color={theme.textSecondary}>
                {ticket.notes}
              </ThemedText>
            </View>
          )}

          {/* OCR识别文本 */}
          {ticket.ocrText && (
            <View style={styles.ocrSection}>
              <TouchableOpacity
                style={styles.ocrHeader}
                onPress={() => setOcrExpanded(!ocrExpanded)}
              >
                <ThemedText variant="smallMedium" color={theme.textMuted}>
                  {t("识别文本")}</ThemedText>
                <FontAwesome6
                  name={ocrExpanded ? "chevron-up" : "chevron-down"}
                  size={12}
                  color={theme.textMuted}
                />
              </TouchableOpacity>
              {ocrExpanded && (
                <ThemedText variant="body" color={theme.textSecondary} style={styles.ocrText}>
                  {ticket.ocrText}
                </ThemedText>
              )}
            </View>
          )}
        </View>
      </ScrollView>

      {/* 删除确认弹窗 */}
      <Modal
        visible={showDeleteConfirm}
        transparent
        animationType="fade"
        onRequestClose={() => setShowDeleteConfirm(false)}
      >
        <Pressable style={styles.modalOverlay} onPress={() => setShowDeleteConfirm(false)}>
          <Pressable style={styles.confirmModal} onPress={e => e.stopPropagation()}>
            <ThemedText variant="h4" color={theme.textPrimary} style={{ marginBottom: Spacing.md }}>
              {t("确认删除")}</ThemedText>
            <ThemedText variant="body" color={theme.textSecondary} style={{ marginBottom: Spacing.lg }}>
              {t("删除后将移至回收站，可在30天内恢复")}</ThemedText>
            <View style={styles.modalButtons}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setShowDeleteConfirm(false)}
              >
                <ThemedText variant="bodyMedium" color={theme.textSecondary}>{t("取消")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.deleteBtn}
                onPress={handleDeleteConfirm}
              >
                {isDeleting ? (
                  <ActivityIndicator color="#FFFFFF" size="small" />
                ) : (
                  <ThemedText variant="bodyMedium" color="#FFFFFF">{t("删除")}</ThemedText>
                )}
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>

      {/* 图片灯箱 */}
      {/* Modal 渲染在独立原生窗口中，必须单独包 GestureHandlerRootView，否则内部手势不生效 */}
      <Modal
        visible={lightboxVisible}
        transparent
        animationType="fade"
        onRequestClose={closeLightbox}
      >
        <GestureHandlerRootView style={styles.lightboxContainer}>
          <TouchableOpacity
            style={styles.lightboxClose}
            onPress={closeLightbox}
          >
            <FontAwesome6 name="xmark" size={24} color="#FFFFFF" />
          </TouchableOpacity>

          <FlatList
            data={ticket.images}
            renderItem={renderLightboxItem}
            keyExtractor={item => item.id}
            horizontal
            pagingEnabled
            scrollEnabled={!lightboxZoomed}
            showsHorizontalScrollIndicator={false}
            initialScrollIndex={lightboxIndex}
            onMomentumScrollEnd={(event) => {
              const index = Math.round(event.nativeEvent.contentOffset.x / SCREEN_WIDTH);
              if (index !== lightboxIndex) setLightboxIndex(index);
            }}
            getItemLayout={(_, index) => ({
              length: SCREEN_WIDTH,
              offset: SCREEN_WIDTH * index,
              index,
            })}
          />

          <View style={styles.lightboxInfo}>
            <TouchableOpacity
              accessibilityRole="button"
              accessibilityLabel={t('导出这张图片')}
              style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 16 }}
              onPress={() => {
                const imageId = ticket.images[lightboxIndex]?.id;
                if (!imageId) return;
                closeLightbox();
                router.push('/pdf-export', { ticketIds: ticket.id, imageId, format: 'images' });
              }}
            >
              <ThemedText color="#FFFFFF">{t('导出这张图片')}</ThemedText>
            </TouchableOpacity>
            <ThemedText variant="body" color="#FFFFFF">
              {lightboxIndex + 1} / {ticket.images.length}
            </ThemedText>
          </View>
        </GestureHandlerRootView>
      </Modal>
    </Screen>
  );
}
