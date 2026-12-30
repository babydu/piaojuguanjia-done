import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useEffect, useCallback, useRef } from 'react';
import {
  ScrollView,
  TouchableOpacity,
  View,
  TextInput,
  Switch,
  ActivityIndicator,
  FlatList,
  Modal,
  Platform,
  KeyboardAvoidingView,
  Dimensions,
  Alert,
  AppState,
  BackHandler,
} from 'react-native';
import { useFocusEffect, useNavigation } from 'expo-router';
import { FontAwesome6 } from '@expo/vector-icons';
import { Image } from 'expo-image';
import DateTimePickerModal from 'react-native-modal-datetime-picker';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter, useSafeSearchParams } from '@/hooks/useSafeRouter';
import { unifiedStorageService } from '@/services/local-storage/UnifiedStorageService';
import AppHeader from '@/components/AppHeader';
import { Button } from '@/components/ui';
import { DropdownPicker } from '@/components/DropdownPicker';
import { TicketStructuredFieldsEditor } from '@/components/ticket-fields/TicketStructuredFieldsEditor';
import { Spacing, BorderRadius } from '@/constants/theme';
import { COMMON_TAGS, getPresetTagLabel } from '@/constants/tags';
import Toast from 'react-native-toast-message';
import { createStyles } from './styles';
import { getPrivacyPasswordStatus, verifyPrivacyPassword } from '@/services/security/PrivacyPasswordService';
import { isPrivacySessionUnlocked, subscribePrivacySession, unlockPrivacySession } from '@/services/security/PrivacySession';
import { usePrivacyBiometricUnlock } from '@/hooks/usePrivacyBiometricUnlock';
import { parseLocalDate } from '@/utils/dateParser';
import {
  CREDIT_CURRENCY,
  mergeCustomValuesForUpdate,
  normalizeMoneyInput,
  type TicketCurrency,
  type TicketCustomFieldValues,
  type TicketFieldDefinition,
} from '@/services/ticket-fields/ticketFields';

const SCREEN_WIDTH = Dimensions.get('window').width;


interface Collection {
  id: string;
  name: string;
}

interface Ticket {
  id: string;
  title: string;
  summary: string | null;
  ocrText: string | null;
  collectionId: string | null;
  location: string | null;
  notes: string | null;
  ticketDate?: string | null;
  expiryDate?: string | null;
  amount?: string | null;
  currency?: TicketCurrency | null;
  customFields?: TicketCustomFieldValues;
  isPrivate: boolean;
  images: Array<{
    id: string;
    url: string;
    thumbnailUrl: string;
    sortOrder: number;
  }>;
  tags: Array<{
    id: string;
    name: string;
  }>;
}

export default function TicketEditScreen() {
  const { t, language } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const navigation = useNavigation();
  const allowExitRef = useRef(false);
  const goBack = router.back;
  const params = useSafeSearchParams<{ id: string }>();

  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [hasChanges, setHasChanges] = useState(false);

  // 原始数据（用于判断是否有修改）
  const originalDataRef = useRef<string>('');
  const originalCustomFieldsRef = useRef<TicketCustomFieldValues>({});

  // 表单数据
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');
  const [notes, setNotes] = useState('');
  const [location, setLocation] = useState('');
  const [ticketDate, setTicketDate] = useState<Date | null>(null);
  const [expiryDate, setExpiryDate] = useState<Date | null>(null);
  const [ocrText, setOcrText] = useState('');
  const [selectedCollection, setSelectedCollection] = useState<string | null>(null);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [isPrivate, setIsPrivate] = useState(false);
  const [amount, setAmount] = useState('');
  const [currency, setCurrency] = useState<TicketCurrency>(CREDIT_CURRENCY);
  const [customValues, setCustomValues] = useState<TicketCustomFieldValues>({});
  const [fieldDefinitions, setFieldDefinitions] = useState<TicketFieldDefinition[]>([]);
  const [images, setImages] = useState<Ticket['images']>([]);

  // 自定义标签输入
  const [customTagInput, setCustomTagInput] = useState('');

  // 日期选择器
  const [showTicketDatePicker, setShowTicketDatePicker] = useState(false);
  const [showExpiryDatePicker, setShowExpiryDatePicker] = useState(false);

  // 合集相关
  const [collections, setCollections] = useState<Collection[]>([]);

  // 退出确认弹窗
  const [showExitConfirm, setShowExitConfirm] = useState(false);
  const [requiresPrivacyVerification, setRequiresPrivacyVerification] = useState(false);
  const [privacyVerified, setPrivacyVerified] = useState(false);
  const [privacyPassword, setPrivacyPassword] = useState('');
  const [privacyHint, setPrivacyHint] = useState<string | null>(null);
  const [isPrivacyVerifying, setIsPrivacyVerifying] = useState(false);

  useEffect(() => {
    const clearPrivateForm = () => {
      setTitle('');
      setSummary('');
      setNotes('');
      setLocation('');
      setOcrText('');
      setAmount('');
      setCurrency(CREDIT_CURRENCY);
      setCustomValues({});
      originalCustomFieldsRef.current = {};
      setImages([]);
      setSelectedTags([]);
      setPrivacyPassword('');
      setPrivacyVerified(false);
      setRequiresPrivacyVerification(true);
    };
    const unsubscribe = subscribePrivacySession(unlocked => {
      if (!unlocked && isPrivateRef.current) clearPrivateForm();
    });
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active' && isPrivate) clearPrivateForm();
    });
    return () => {
      subscription.remove();
      unsubscribe();
    };
  }, [isPrivate]);

  const isPrivateRef = useRef(false);
  const backTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    isPrivateRef.current = isPrivate;
  }, [isPrivate]);

  // 保存成功后延时返回，让用户看清 Toast；若页面已卸载或用户已手动返回则取消。
  const scheduleBack = useCallback(() => {
    if (backTimerRef.current) clearTimeout(backTimerRef.current);
    backTimerRef.current = setTimeout(() => {
      backTimerRef.current = null;
      allowExitRef.current = true;
      router.back();
    }, 500);
  }, [router]);

  useEffect(() => {
    return () => {
      if (backTimerRef.current) clearTimeout(backTimerRef.current);
      if (isPrivateRef.current) {
        unifiedStorageService.clearPrivateImageCache().catch(() => {});
      }
    };
  }, []);

  // 格式化日期
  const formatDate = (date: Date | null): string => {
    if (!date) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  };

  // 检测数据变化
  const checkHasChanges = useCallback(() => {
    const currentData = JSON.stringify({
      title, summary, notes, location, ticketDate: formatDate(ticketDate),
      expiryDate: formatDate(expiryDate), ocrText, selectedCollection,
       selectedTags, isPrivate, amount, currency, customValues,
    });
    return currentData !== originalDataRef.current;
  }, [title, summary, notes, location, ticketDate, expiryDate, ocrText, selectedCollection, selectedTags, isPrivate, amount, currency, customValues]);

  // 加载票据数据
  useEffect(() => {
    const fetchData = async () => {
      if (!params.id) {
        setIsLoading(false);
        Toast.show({ type: 'error', text1: t("无法打开编辑页"), text2: t("缺少票据标识") });
        goBack();
        return;
      }

      setIsLoading(true);
      try {
        const settings = await unifiedStorageService.getSettings();
        setFieldDefinitions(settings.ticketFieldDefinitions ?? []);
        const indexItem = (await unifiedStorageService.getTicketIndex()).tickets.find(item => item.id === params.id);
        if (indexItem?.isPrivate && !privacyVerified && !isPrivacySessionUnlocked()) {
          const status = await getPrivacyPasswordStatus();
          setPrivacyHint(status.hint);
          setRequiresPrivacyVerification(true);
          setIsLoading(false);
          return;
        }
        const localTicket = await unifiedStorageService.getTicket(params.id);

        if (localTicket) {
          if (localTicket.isPrivate && !privacyVerified && !isPrivacySessionUnlocked()) {
            const status = await getPrivacyPasswordStatus();
            setPrivacyHint(status.hint);
            setRequiresPrivacyVerification(true);
            setIsLoading(false);
            return;
          }
          // 本地仓库返回票据及其本地图片路径。
          if ('localPath' in localTicket && localTicket.localPath) {
            // 本地票据
            const ticket = localTicket;
            setTitle(ticket.title || '');
            setSummary(ticket.summary || '');
            setNotes(ticket.notes || '');
            setLocation(ticket.location || '');
            setTicketDate(parseLocalDate(ticket.ticketDate));
            setExpiryDate(parseLocalDate(ticket.expiryDate));
            setOcrText(ticket.ocrText || '');
            setSelectedCollection(ticket.collectionId || null);
            setAmount(ticket.amount ?? '');
            setCurrency(ticket.currency ?? CREDIT_CURRENCY);
            const loadedCustomValues = { ...(ticket.customFields ?? {}) };
            setCustomValues(loadedCustomValues);
            originalCustomFieldsRef.current = { ...loadedCustomValues };
            setIsPrivate(ticket.isPrivate);
            isPrivateRef.current = ticket.isPrivate;
            // 图片需要转换为本地的 URI
            const ticketImages = await Promise.all(ticket.images.map(async (img, idx) => ({
              id: img.id,
              url: await unifiedStorageService.resolveTicketImageUri(ticket.id, img.localPath),
              thumbnailUrl: img.thumbnailPath 
                ? await unifiedStorageService.resolveTicketImageUri(ticket.id, img.thumbnailPath)
                : await unifiedStorageService.resolveTicketImageUri(ticket.id, img.localPath),
              sortOrder: img.sortOrder ?? idx,
            })));
            setImages(ticketImages);
            setSelectedTags(ticket.tags || []);
            
            // 保存原始数据
            originalDataRef.current = JSON.stringify({
              title: ticket.title || '',
              summary: ticket.summary || '',
              notes: ticket.notes || '',
              location: ticket.location || '',
              ticketDate: ticket.ticketDate || '',
              expiryDate: ticket.expiryDate || '',
              ocrText: ticket.ocrText || '',
              selectedCollection: ticket.collectionId,
              selectedTags: ticket.tags || [],
              isPrivate: ticket.isPrivate,
              amount: ticket.amount || '',
              currency: ticket.currency ?? CREDIT_CURRENCY,
              customValues: loadedCustomValues,
            });
          }
        } else {
          Toast.show({ type: 'error', text1: t("票据不存在") });
          goBack();
          return;
        }

        // 使用统一存储服务获取合集列表
        const collectionsData = await unifiedStorageService.getCollections();
        setCollections(collectionsData.map(c => ({ id: c.id, name: c.name })));
      } catch (error) {
        console.error('加载数据失败:', error);
        Toast.show({ type: 'error', text1: t("加载失败"), text2: t("无法加载票据数据") });
      } finally {
        setIsLoading(false);
      }
    };

    fetchData();
  }, [goBack, params.id, privacyVerified, t]);

  const completePrivacyUnlock = () => {
    setPrivacyPassword('');
    setRequiresPrivacyVerification(false);
    unlockPrivacySession();
    setPrivacyVerified(true);
  };

  const handleVerifyPrivacy = async () => {
    if (!privacyPassword) {
      Toast.show({ type: 'error', text1: t("请输入隐私箱密码") });
      return;
    }

    setIsPrivacyVerifying(true);
    try {
      const status = await getPrivacyPasswordStatus();
      if (!status.hasPassword) {
        Toast.show({ type: 'info', text1: t("请先设置隐私箱密码") });
        router.replace('/privacy-password');
        return;
      }
      if (!(await verifyPrivacyPassword(privacyPassword))) {
        setPrivacyHint(status.hint);
        Toast.show({ type: 'error', text1: t("密码错误") });
        return;
      }
      completePrivacyUnlock();
    } catch {
      Toast.show({ type: 'error', text1: t("无法验证隐私箱密码") });
    } finally {
      setIsPrivacyVerifying(false);
    }
  };

  const { biometricAvailable, biometricAuthenticating, unlockWithBiometrics } = usePrivacyBiometricUnlock(completePrivacyUnlock);

  // 监听数据变化
  useEffect(() => {
    setHasChanges(checkHasChanges());
  }, [checkHasChanges]);

  // 切换标签
  const toggleTag = (tagName: string) => {
    setSelectedTags(prev =>
      prev.includes(tagName) ? prev.filter(t => t !== tagName) : [...prev, tagName]
    );
  };

  // 添加自定义标签
  const addCustomTag = () => {
    const tag = customTagInput.trim();
    if (!tag) return;
    if (selectedTags.includes(tag)) {
      Toast.show({ type: 'info', text1: t("标签已存在") });
      return;
    }
    setSelectedTags(prev => [...prev, tag]);
    setCustomTagInput('');
  };

  // 创建合集
  const handleCreateCollection = async (name: string) => {
    if (!name.trim()) return;
    
    try {
      // 使用统一存储服务创建合集
      const newCollection = await unifiedStorageService.createCollection(name.trim());
      setSelectedCollection(newCollection.id);
      
      // 刷新合集列表
      const collectionsData = await unifiedStorageService.getCollections();
      setCollections(collectionsData.map(c => ({ id: c.id, name: c.name })));
      
      Toast.show({ type: 'success', text1: t("创建成功") });
    } catch (error) {
      console.error('创建合集失败:', error);
      Toast.show({ type: 'error', text1: t("创建失败") });
    }
  };

  // 保存票据
  const handleSave = async () => {
    if (!title.trim()) {
      Toast.show({ type: 'error', text1: t("请填写标题") });
      return;
    }

    let money: ReturnType<typeof normalizeMoneyInput>;
    let mergedCustomFields: TicketCustomFieldValues;
    try {
      money = normalizeMoneyInput(amount, currency);
      // 未知定义可能尚未随备份恢复，不能走严格的“全部 ID 必须存在”校验。
      // 只提交活动字段的当前值，再由合并逻辑追加停用/删除/未知的原始历史值。
      const activeIds = new Set(fieldDefinitions
        .filter(field => field.enabled && !field.deletedAt)
        .map(field => field.id));
      const activeValues = Object.fromEntries(
        Object.entries(customValues).filter(([id]) => activeIds.has(id)),
      );
      mergedCustomFields = mergeCustomValuesForUpdate(
        activeValues,
        fieldDefinitions,
        originalCustomFieldsRef.current,
      );
      for (const [id, value] of Object.entries(originalCustomFieldsRef.current)) {
        if (!fieldDefinitions.some(field => field.id === id) && value) {
          mergedCustomFields[id] = value;
        }
      }
    } catch (error) {
      Toast.show({
        type: 'error',
        text1: t("请检查金额和自定义字段"),
        text2: error instanceof Error ? t(error.message) : t("输入格式不正确"),
      });
      return;
    }

    setIsSaving(true);
    try {
      // 使用统一存储服务更新票据
      const result = await unifiedStorageService.updateTicket(
        params.id,
        {
          title: title.trim(),
          summary: summary.trim() || undefined,
          notes: notes.trim() || undefined,
          location: location.trim() || undefined,
          ticketDate: formatDate(ticketDate) || undefined,
          expiryDate: formatDate(expiryDate) || undefined,
          ocrText: ocrText.trim() || undefined,
          collectionId: selectedCollection || undefined,
          tags: selectedTags,
          isPrivate,
          // 空金额也必须保留自有键：undefined 会覆盖旧值，而不是被存储层当成“未提交”。
          amount: money.amount,
          currency: money.currency,
          customFields: mergedCustomFields,
        }
      );

      if (result) {
        Toast.show({ type: 'success', text1: t("保存成功"), position: 'top' });
        scheduleBack();
      } else {
        Toast.show({ type: 'error', text1: t("保存失败"), text2: t("票据不存在") });
      }
    } catch (error) {
      console.error('保存失败:', error);
      Toast.show({ type: 'error', text1: t("保存失败") });
    } finally {
      setIsSaving(false);
    }
  };

  // 处理返回
  const handleBackPress = useCallback(() => {
    if (hasChanges) {
      setShowExitConfirm(true);
      return true;
    }
    return false;
  }, [hasChanges]);

  useFocusEffect(useCallback(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleBackPress);
    return () => subscription.remove();
  }, [handleBackPress]));

  // 统一拦截 iOS 侧滑、头部返回和 Android 返回，避免手势绕过未保存确认。
  useEffect(() => {
    const unsubscribe = navigation.addListener('beforeRemove', event => {
      if (allowExitRef.current || !hasChanges) return;
      event.preventDefault();
      setShowExitConfirm(true);
    });
    return unsubscribe;
  }, [navigation, hasChanges]);

  const confirmExit = () => {
    setShowExitConfirm(false);
    allowExitRef.current = true;
    router.back();
  };

  const renderImageItem = ({ item, index }: { item: { url: string }; index: number }) => (
    <TouchableOpacity style={styles.imageSlide} onPress={() => setCurrentImageIndex(index)}>
      <Image
        source={{ uri: item.url }}
        style={styles.previewImage}
        contentFit="contain"
        cachePolicy={isPrivate ? 'memory' : 'disk'}
      />
      <View style={styles.imageBadge}>
        <ThemedText variant="caption" color="#FFFFFF">{index + 1}/{images.length}</ThemedText>
      </View>
    </TouchableOpacity>
  );

  if (isLoading) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader showBack title={t("编辑票据")} onBackPress={handleBackPress} />
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={theme.accent} />
        </View>
      </Screen>
    );
  }

  if (requiresPrivacyVerification) {
    return (
      <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
        <AppHeader showBack title={t("验证隐私箱")} />
        <View style={[styles.loadingContainer, { paddingHorizontal: Spacing.lg }]}>
          <FontAwesome6 name="lock" size={36} color={theme.accent} />
          <ThemedText variant="bodyMedium" color={theme.textPrimary} style={{ marginTop: Spacing.md }}>
            {t("请输入隐私箱密码后编辑票据")}</ThemedText>
          {privacyHint && (
            <ThemedText variant="small" color={theme.textMuted} style={{ marginTop: Spacing.xs }}>
              {t("提示：")}{privacyHint}
            </ThemedText>
          )}
          <TextInput
            secureTextEntry
            value={privacyPassword}
            onChangeText={setPrivacyPassword}
            placeholder={t("隐私箱密码")}
            placeholderTextColor={theme.textMuted}
            style={[styles.textInput, { alignSelf: 'stretch', marginTop: Spacing.lg }]}
            onSubmitEditing={handleVerifyPrivacy}
          />
          <TouchableOpacity
            style={[styles.saveButton, { alignSelf: 'stretch', marginTop: Spacing.md }]}
            onPress={handleVerifyPrivacy}
            disabled={isPrivacyVerifying}
          >
            {isPrivacyVerifying ? <ActivityIndicator color={theme.onAccent} /> : <ThemedText variant="bodyMedium" color={theme.onAccent}>{t("验证")}</ThemedText>}
          </TouchableOpacity>
          {biometricAvailable ? (
            <Button
              label={t("使用生物识别解锁")}
              icon="fingerprint"
              variant="secondary"
              onPress={() => { void unlockWithBiometrics(); }}
              loading={biometricAuthenticating}
              disabled={isPrivacyVerifying}
              fullWidth
              style={{ marginTop: Spacing.md }}
            />
          ) : null}
        </View>
      </Screen>
    );
  }

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader showBack title={t("编辑票据")} onBackPress={handleBackPress} />

      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={styles.scrollContent} keyboardShouldPersistTaps="handled">
          {/* 图片预览 */}
          {images.length > 0 && (
            <View style={styles.imageSection}>
              <FlatList
                data={images}
                renderItem={renderImageItem}
                keyExtractor={(item) => item.id}
                horizontal
                pagingEnabled
                showsHorizontalScrollIndicator={false}
                onMomentumScrollEnd={(e) => {
                  const newIndex = Math.round(e.nativeEvent.contentOffset.x / SCREEN_WIDTH);
                  if (newIndex !== currentImageIndex && newIndex >= 0 && newIndex < images.length) {
                    setCurrentImageIndex(newIndex);
                  }
                }}
                style={styles.imageCarousel}
                getItemLayout={(_, index) => ({ length: SCREEN_WIDTH, offset: SCREEN_WIDTH * index, index })}
              />
            </View>
          )}

          {/* 表单区域 */}
            <View style={styles.formSection}>
            {/* 标题 */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textSecondary}>{t("标题 *")}</ThemedText>
              <TextInput
                style={styles.textInput}
                value={title}
                onChangeText={setTitle}
                placeholder={t("请输入票据标题")}
                placeholderTextColor={theme.textMuted}
              />
            </View>

            {/* 简介 */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textSecondary}>{t("简介")}</ThemedText>
              <TextInput
                style={[styles.textInput, styles.textArea]}
                value={summary}
                onChangeText={setSummary}
                placeholder={t("票据内容概述（可AI自动生成）")}
                placeholderTextColor={theme.textMuted}
                multiline
                textAlignVertical="top"
              />
            </View>

            {/* 位置 - 重要字段，紧随标题与简介 */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textSecondary}>{t("位置")}</ThemedText>
              <View style={styles.inputWithIcon}>
                <FontAwesome6 name="location-dot" size={14} color={theme.textMuted} style={styles.inputIcon} />
                <TextInput
                  style={styles.textInputWithIcon}
                  value={location}
                  onChangeText={setLocation}
                  placeholder={t("添加位置信息")}
                  placeholderTextColor={theme.textMuted}
                />
              </View>
            </View>

            {/* 标签 - 预设 + 自定义 */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textSecondary}>{t("标签")}</ThemedText>
              
              {/* 已选标签 */}
              {selectedTags.length > 0 && (
                <View style={styles.selectedTagsRow}>
                  {selectedTags.map(tag => (
                    <TouchableOpacity 
                      key={tag} 
                      style={styles.selectedTag}
                      onPress={() => toggleTag(tag)}
                    >
                      <ThemedText variant="small" color={theme.accent}>{getPresetTagLabel(tag, t)}</ThemedText>
                      <FontAwesome6 name="xmark" size={10} color={theme.accent} style={{ marginLeft: 4 }} />
                    </TouchableOpacity>
                  ))}
                </View>
              )}
              
              {/* 预设标签 */}
              <View style={styles.tagsRow}>
                {COMMON_TAGS.map(tag => (
                  <TouchableOpacity
                    key={tag.id}
                    style={[styles.tagChip, selectedTags.includes(tag.key) && styles.tagChipSelected]}
                    onPress={() => toggleTag(tag.key)}
                  >
                    <ThemedText variant="small" color={selectedTags.includes(tag.key) ? theme.onAccent : theme.textSecondary}>
                      {getPresetTagLabel(tag.key, t)}
                    </ThemedText>
                  </TouchableOpacity>
                ))}
              </View>
              
              {/* 自定义标签输入 */}
              <View style={styles.customTagRow}>
                <TextInput
                  style={styles.customTagInput}
                  value={customTagInput}
                  onChangeText={setCustomTagInput}
                  placeholder={t("输入自定义标签...")}
                  placeholderTextColor={theme.textMuted}
                  onSubmitEditing={addCustomTag}
                  returnKeyType="done"
                />
                <TouchableOpacity 
                  style={[styles.addTagBtn, !customTagInput.trim() && styles.addTagBtnDisabled]}
                  onPress={addCustomTag}
                  disabled={!customTagInput.trim()}
                >
                  <FontAwesome6 name="plus" size={12} color={customTagInput.trim() ? theme.onAccent : theme.textMuted} />
                </TouchableOpacity>
              </View>
            </View>

            {/* 合集 - 下拉选择 */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textSecondary}>{t("合集")}</ThemedText>
              <DropdownPicker
                label={t("合集")}
                value={selectedCollection}
                options={collections.map(c => ({ id: c.id, name: c.name }))}
                placeholder={t("选择合集（可选）")}
                onChange={setSelectedCollection}
                allowCreate
                onCreate={handleCreateCollection}
                theme={theme}
              />
            </View>

            {/* 票据日期 */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textSecondary}>{t("票据日期")}</ThemedText>
              <TouchableOpacity style={styles.pickerButton} onPress={() => setShowTicketDatePicker(true)}>
                <FontAwesome6 name="calendar" size={14} color={theme.textMuted} style={styles.inputIcon} />
                <ThemedText variant="body" color={ticketDate ? theme.textPrimary : theme.textMuted}>
                  {ticketDate ? formatDate(ticketDate) : t("选择票据日期（可选）")}
                </ThemedText>
              </TouchableOpacity>
            </View>

            {/* 失效日期 */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textSecondary}>{t("失效日期")}</ThemedText>
              <TouchableOpacity style={styles.pickerButton} onPress={() => setShowExpiryDatePicker(true)}>
                <FontAwesome6 name="clock" size={14} color={theme.textMuted} style={styles.inputIcon} />
                <ThemedText variant="body" color={expiryDate ? theme.textPrimary : theme.textMuted}>
                  {expiryDate ? formatDate(expiryDate) : t("选择失效日期（可选）")}
                </ThemedText>
              </TouchableOpacity>
            </View>

            {/* 备注 */}
            <View style={styles.inputGroup}>
              <ThemedText variant="smallMedium" color={theme.textSecondary}>{t("备注")}</ThemedText>
              <TextInput
                style={[styles.textInput, styles.textArea]}
                value={notes}
                onChangeText={setNotes}
                placeholder={t("添加备注信息...")}
                placeholderTextColor={theme.textMuted}
                multiline
                textAlignVertical="top"
              />
            </View>

            <TicketStructuredFieldsEditor
              theme={theme}
              amount={amount}
              currency={currency}
              values={customValues}
              definitions={fieldDefinitions}
              onAmountChange={setAmount}
              onCurrencyChange={setCurrency}
              onValuesChange={setCustomValues}
            />

            {/* 私密开关 */}
            <View style={styles.switchRow}>
              <View style={styles.switchLabel}>
                <FontAwesome6 name="lock" size={14} color={theme.textSecondary} style={{ marginRight: Spacing.sm }} />
                <ThemedText variant="body" color={theme.textPrimary}>{t("设为私密")}</ThemedText>
              </View>
               <Switch
                 value={isPrivate}
                 onValueChange={setIsPrivate}
                 trackColor={{ false: theme.border, true: theme.accent + '60' }}
                 thumbColor={isPrivate ? theme.accent : theme.backgroundDefault}
               />
             </View>
           </View>

          {/* 保存按钮 */}
          <TouchableOpacity 
            style={[styles.saveButton, isSaving && styles.saveButtonDisabled]} 
            onPress={handleSave}
            disabled={isSaving}
          >
            {isSaving ? (
              <ActivityIndicator size="small" color={theme.onAccent} />
            ) : (
              <>
                <FontAwesome6 name="check" size={14} color={theme.onAccent} />
                <ThemedText variant="smallMedium" color={theme.onAccent} style={{ marginLeft: Spacing.sm }}>
                  {t("保存")}</ThemedText>
              </>
            )}
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>

      {/* 日期选择器 */}
      <DateTimePickerModal
        isVisible={showTicketDatePicker}
        mode="date"
        onConfirm={(date) => { setTicketDate(date); setShowTicketDatePicker(false); }}
        onCancel={() => setShowTicketDatePicker(false)}
        display={Platform.OS === 'ios' ? 'inline' : 'default'}
        locale={language === 'en' ? 'en-US' : language === 'zh-TW' ? 'zh-TW' : 'zh-CN'}
      />
      <DateTimePickerModal
        isVisible={showExpiryDatePicker}
        mode="date"
        onConfirm={(date) => { setExpiryDate(date); setShowExpiryDatePicker(false); }}
        onCancel={() => setShowExpiryDatePicker(false)}
        display={Platform.OS === 'ios' ? 'inline' : 'default'}
        locale={language === 'en' ? 'en-US' : language === 'zh-TW' ? 'zh-TW' : 'zh-CN'}
      />

      {/* 退出确认弹窗 */}
      <Modal visible={showExitConfirm} transparent animationType="fade" onRequestClose={() => setShowExitConfirm(false)}>
        <TouchableOpacity style={styles.modalOverlay} onPress={() => setShowExitConfirm(false)}>
          <View style={styles.confirmModal}>
            <FontAwesome6 name="circle-exclamation" size={32} color={theme.warning} />
            <ThemedText variant="bodyMedium" color={theme.textPrimary} style={{ marginTop: Spacing.md }}>
              {t("有未保存的修改")}</ThemedText>
            <ThemedText variant="small" color={theme.textMuted} style={{ marginTop: Spacing.xs, textAlign: 'center' }}>
              {t("确定要放弃修改吗？")}</ThemedText>
            <View style={styles.confirmButtons}>
              <TouchableOpacity style={styles.confirmBtn} onPress={() => setShowExitConfirm(false)}>
                <ThemedText variant="smallMedium" color={theme.textSecondary}>{t("取消")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.confirmBtn, styles.confirmBtnPrimary]} onPress={confirmExit}>
                <ThemedText variant="smallMedium" color={theme.onAccent}>{t("放弃")}</ThemedText>
              </TouchableOpacity>
            </View>
          </View>
        </TouchableOpacity>
      </Modal>
    </Screen>
  );
}
