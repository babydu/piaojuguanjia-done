import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect, useRef, useReducer } from 'react';
import {
  ScrollView,
  TouchableOpacity,
  View,
  ActivityIndicator,
  Keyboard,
  BackHandler,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import * as FileSystem from 'expo-file-system/legacy';
import { ImageEditorModal } from '@/components/ImageEditor';
import { ConfirmDialog } from '@/components/ui';
import { TicketImageSection } from './TicketImageSection';
import { TicketBasicInfoSection, TicketDatePickers } from './TicketBasicInfoSection';
import { TicketTagsSection } from './TicketTagsSection';
import { TicketCollectionSection } from './TicketCollectionSection';
import { unifiedStorageService, type UserLlmConfig } from '@/services/local-storage';
import type { TicketFieldDefinition } from '@/services/ticket-fields/ticketFields';
import { createStyles } from './styles';
import {
  createInitialTicketFormState,
  ticketFormReducer,
  validateStructuredTicketFields,
  type TicketFormUpdate,
  type ValidatedTicketStructuredFields,
} from './ticketFormReducer';
import { requestLlmTicketOrganization } from '@/services/ai/UserAiService';
import { getPrivacyPasswordStatus } from '@/services/security/PrivacyPasswordService';
import { useTicketOcr } from './hooks/useTicketOcr';

interface Collection {
  id: string;
  name: string;
}

interface Tag {
  id: string;
  name: string;
}

/** 单张票据最多可录入的图片数，与图片区域的新增入口保持一致。 */
const MAX_IMAGE_COUNT = 9;

export default function TicketUploadScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();

  // 图片
  const [images, setImages] = useState<string[]>([]);

  // 用户设置
  const [aiServiceEnabled, setAiServiceEnabled] = useState(true); // AI服务开关（默认开启）
  const [llmConfig, setLlmConfig] = useState<UserLlmConfig | null>(null);

  // 基础票据表单统一由纯 reducer 更新；图片、识别流程和弹窗仍保留独立状态。
  const [form, dispatchForm] = useReducer(ticketFormReducer, undefined, () => createInitialTicketFormState());
  const {
    title,
    summary,
    ticketDate,
    expiryDate,
    location,
    notes,
    ocrText,
    tagNames,
    tagInput,
    collectionId,
    isPrivate,
    amount,
    currency,
    customValues,
  } = form;
  const updateForm = useCallback((patch: TicketFormUpdate) => {
    dispatchForm({ type: 'update', patch });
  }, []);
  const setTitle = useCallback((value: string) => updateForm({ title: value }), [updateForm]);
  const setSummary = useCallback((value: string) => updateForm({ summary: value }), [updateForm]);
  const setLocation = useCallback((value: string) => updateForm({ location: value }), [updateForm]);
  const setNotes = useCallback((value: string) => updateForm({ notes: value }), [updateForm]);
  const setOcrText = useCallback((value: string | null) => updateForm({ ocrText: value }), [updateForm]);
  const setTagNames = useCallback((value: string[] | ((current: string[]) => string[])) => {
    updateForm(current => ({
      tagNames: typeof value === 'function' ? value(current.tagNames) : value,
    }));
  }, [updateForm]);
  const setTagInput = useCallback((value: string) => updateForm({ tagInput: value }), [updateForm]);
  const setCollectionId = useCallback((value: string | null) => updateForm({ collectionId: value }), [updateForm]);
  const setIsPrivate = useCallback((value: boolean) => updateForm({ isPrivate: value }), [updateForm]);
  const [fieldDefinitions, setFieldDefinitions] = useState<TicketFieldDefinition[]>([]);
  const isPrivateRef = useRef(isPrivate);

  // 合集列表
  const [collections, setCollections] = useState<Collection[]>([]);

  // 标签列表
  const [existingTags, setExistingTags] = useState<Tag[]>([]);

  // 合集选择器Modal
  const [collectionModalVisible, setCollectionModalVisible] = useState(false);

  // 新建合集Modal
  const [newCollectionModalVisible, setNewCollectionModalVisible] = useState(false);
  const [newCollectionName, setNewCollectionName] = useState('');
  const [isCreatingCollection, setIsCreatingCollection] = useState(false);

  // 标签选择器
  const [showTagSuggestions, setShowTagSuggestions] = useState(false);
  const [filteredTags, setFilteredTags] = useState<Tag[]>([]);

  // 日期选择器
  const [showTicketDatePicker, setShowTicketDatePicker] = useState(false);
  const [showExpiryDatePicker, setShowExpiryDatePicker] = useState(false);

  // 图片编辑器状态
  const [imageEditorVisible, setImageEditorVisible] = useState(false);
  const [pendingImageUri, setPendingImageUri] = useState<string | null>(null); // 待编辑的新图片
  const [editingImageIndex, setEditingImageIndex] = useState<number | null>(null); // 编辑现有图片的索引
  // 多选后逐张进入编辑器：队列保存尚未编辑的图片，保存成功后自动切到下一张。
  const pendingImageQueueRef = useRef<string[]>([]);
  // 仅当上一张成功保存时才继续队列；用户取消则丢弃剩余待编辑图片。
  const continueQueueAfterSaveRef = useRef(false);

  // 状态
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [leaveConfirmVisible, setLeaveConfirmVisible] = useState(false);
  const [isOrganizing, setIsOrganizing] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const organizeAbortRef = useRef<AbortController | null>(null);

  // 设备ID（用于云端存储过滤）
  const [deviceId, setDeviceId] = useState<string | null>(null);

  // 仅跟踪本次在编辑器中生成的缓存图；图库原图/外部 URI 不得删除。
  const generatedDraftImagesRef = useRef<Set<string>>(new Set());
  const cleanupGeneratedDraftImages = useCallback((uris?: Iterable<string>) => {
    const targets = uris ? [...uris].filter(uri => generatedDraftImagesRef.current.has(uri)) : [...generatedDraftImagesRef.current];
    for (const uri of targets) {
      generatedDraftImagesRef.current.delete(uri);
      void Promise.resolve()
        .then(() => FileSystem.deleteAsync(uri, { idempotent: true }))
        .catch(() => undefined);
    }
  }, []);
  // AI推荐的标签（待选中状态，需要用户点击添加）
  const [suggestedTags, setSuggestedTags] = useState<string[]>([]);

  // 识别协调：本地 OCR、云端多模态确认、重试与进度均由 hook 管理
  const {
    isOcrLoading,
    isCloudRecognition,
    isConfirmingVision,
    visionConfirm,
    ocrProgress,
    hasOcrAttempted,
    isRecognitionBusy,
    handleOcrStart,
    handleOcrRecognize,
    handleOcrRetry,
    closeVisionConfirmation,
    confirmVisionRecognition,
  } = useTicketOcr({
    images,
    llmConfig,
    isPrivateRef,
    organizeAbortRef,
    collections,
    existingTagNames: existingTags.map(item => item.name),
    tagNames,
    suggestedTags,
    setSuggestedTags,
    draft: { title, summary, location, notes, ocrText },
    dispatchForm,
    setOcrText,
  });

  // 初始化统一存储服务
  useEffect(() => {
    unifiedStorageService.initialize();
  }, []);

  // 加载合集列表（优先本地，云端补充）
  const loadCollections = useCallback(async () => {
    try {
      const collections = await unifiedStorageService.getCollections();
      setCollections(collections.map(c => ({ id: c.id, name: c.name })));
    } catch (error) {
      console.error('加载合集失败:', error);
    }
  }, []);

  // 加载标签列表（优先本地，云端补充）
  const loadTags = useCallback(async () => {
    try {
      const tags = await unifiedStorageService.getTags();
      setExistingTags(tags.map(t => ({ id: t.id, name: t.name })));
    } catch (error) {
      console.error('加载标签失败:', error);
    }
  }, []);

  // 加载用户设置
  const loadUserSettings = useCallback(async () => {
    try {
      // 从本地存储获取设置
      const settings = await unifiedStorageService.getSettings();
      setAiServiceEnabled(settings.aiServiceEnabled !== false);
      setLlmConfig(settings.llm ?? null);
      setFieldDefinitions(settings.ticketFieldDefinitions ?? []);
      // 本地优先版的云端备份由 WebDAV 设置独立管理。
    } catch (error) {
      console.error('加载用户设置失败:', error);
    }
  }, []);

  useEffect(() => {
    loadCollections();
    loadTags();
    loadUserSettings();
  }, [loadCollections, loadTags, loadUserSettings]);

  useEffect(() => () => {
    cleanupGeneratedDraftImages();
    organizeAbortRef.current?.abort();
    organizeAbortRef.current = null;
  }, [cleanupGeneratedDraftImages]);

  const hasUnsavedDraft = images.length > 0 || Boolean(
    title || summary || location || notes || ocrText || tagInput || tagNames.length || collectionId
    || ticketDate || expiryDate || amount.trim() || Object.keys(customValues).length,
  );
  const leaveUpload = useCallback(() => {
    cleanupGeneratedDraftImages();
    if (router.canGoBack()) router.back();
    else router.replace('/');
  }, [router, cleanupGeneratedDraftImages]);
  const requestLeaveUpload = useCallback(() => {
    if (isSubmittingRef.current) return;
    if (!hasUnsavedDraft) {
      leaveUpload();
      return;
    }
    setLeaveConfirmVisible(true);
  }, [hasUnsavedDraft, leaveUpload]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      // 弹窗自行处理返回键，避免父页面同时提示丢弃草稿。
      if (imageEditorVisible || collectionModalVisible || newCollectionModalVisible || showTicketDatePicker || showExpiryDatePicker) {
        return false;
      }
      requestLeaveUpload();
      return true;
    });
    return () => subscription.remove();
  }, [collectionModalVisible, imageEditorVisible, newCollectionModalVisible, requestLeaveUpload, showExpiryDatePicker, showTicketDatePicker]);

  // 标签输入过滤
  const handleTagInputChange = (text: string) => {
    setTagInput(text);
    if (text.trim()) {
      const filtered = existingTags.filter(tag =>
        tag.name.toLowerCase().includes(text.trim().toLowerCase()) &&
        !tagNames.includes(tag.name)
      );
      setFilteredTags(filtered);
      setShowTagSuggestions(filtered.length > 0);
    } else {
      setShowTagSuggestions(false);
    }
  };

  // 拍照 - 选择后直接进入编辑器
  const handleTakePhoto = async () => {
    if (images.length >= MAX_IMAGE_COUNT) {
      Toast.show({
        type: 'info',
        text1: t("图片数量已达上限"),
        text2: t("同一票据最多 {max} 张图片", { max: MAX_IMAGE_COUNT }),
      });
      return;
    }

    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      Toast.show({ type: 'error', text1: t("权限不足"), text2: t("需要相机权限才能拍照") });
      return;
    }

    const result = await ImagePicker.launchCameraAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 0.9,
    });

    if (!result.canceled && result.assets[0]) {
      const asset = result.assets[0];

      // 图片预检：检查图片大小
      try {
        const fileInfo = await FileSystem.getInfoAsync(asset.uri);
        if (fileInfo.exists && fileInfo.size) {
          const sizeMB = fileInfo.size / (1024 * 1024);

          // 超过 15MB 提示用户
          if (sizeMB > 15) {
            Toast.show({
              type: 'warning',
              text1: t("图片过大"),
              text2: t("图片大小 {size}MB，建议先压缩后再上传", { size: sizeMB.toFixed(1) })
            });
          }

          // 超过 20MB 拒绝
          if (sizeMB > 20) {
            Toast.show({
              type: 'error',
              text1: t("图片过大"),
              text2: t("图片大小 {size}MB，超过 20MB 限制", { size: sizeMB.toFixed(1) })
            });
            return;
          }
        }
      } catch (error) {
        console.warn('获取图片信息失败:', error);
      }

      // 直接进入编辑器，自动扫描
      setPendingImageUri(asset.uri);
      setEditingImageIndex(null);
      setImageEditorVisible(true);
    }
  };

  // 从相册选择 - 支持多选，逐张进入编辑器
  const handlePickImage = async () => {
    if (images.length >= MAX_IMAGE_COUNT) {
      Toast.show({
        type: 'info',
        text1: t("图片数量已达上限"),
        text2: t("同一票据最多 {max} 张图片", { max: MAX_IMAGE_COUNT }),
      });
      return;
    }

    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        Toast.show({ type: 'error', text1: t("权限不足"), text2: t("需要相册权限才能选择图片") });
        return;
      }

      const remaining = MAX_IMAGE_COUNT - images.length;
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: true,
        selectionLimit: remaining,
        allowsEditing: false,
        quality: 0.9,
      });

      if (result.canceled || result.assets.length === 0) return;

      // 部分平台会忽略 selectionLimit；超出时明确提示并只保留可容纳的张数，不静默丢弃。
      const selected = result.assets.slice(0, remaining);
      if (result.assets.length > remaining) {
        Toast.show({
          type: 'warning',
          text1: t("图片数量已达上限"),
          text2: t("最多添加 {max} 张图片，已保留前 {kept} 张", { max: MAX_IMAGE_COUNT, kept: remaining }),
        });
      }

      const [first, ...rest] = selected;
      if (!first) return;
      pendingImageQueueRef.current = rest.map(asset => asset.uri);
      continueQueueAfterSaveRef.current = false;
      setPendingImageUri(first.uri);
      setEditingImageIndex(null);
      setImageEditorVisible(true);
    } catch {
      Toast.show({ type: 'error', text1: t("无法选择图片"), text2: t("请检查相册权限后重试") });
    }
  };

  // 编辑现有图片
  const handleEditImage = (index: number) => {
    continueQueueAfterSaveRef.current = false;
    pendingImageQueueRef.current = [];
    setPendingImageUri(images[index]);
    setEditingImageIndex(index);
    setImageEditorVisible(true);
  };

  // 图片编辑完成回调
  const handleImageEditSave = (editedUri: string) => {
    generatedDraftImagesRef.current.add(editedUri);
    if (editingImageIndex !== null) {
      // 更新现有图片
      setImages(prev => prev.map((uri, i) => i === editingImageIndex ? editedUri : uri));
    } else if (images.length >= MAX_IMAGE_COUNT) {
      // 兜底：编辑器打开期间数量已被占满，提示并清理本次生成图，不静默截断。
      cleanupGeneratedDraftImages([editedUri]);
      pendingImageQueueRef.current = [];
      Toast.show({
        type: 'warning',
        text1: t("图片数量已达上限"),
        text2: t("同一票据最多 {max} 张图片", { max: MAX_IMAGE_COUNT }),
      });
    } else {
      // 标记继续处理队列；实际切换在关闭回调中完成，避免与编辑器的关闭流程竞争。
      continueQueueAfterSaveRef.current = true;
      setImages(prev => [...prev, editedUri]);
    }
    setImageEditorVisible(false);
    setPendingImageUri(null);
    setEditingImageIndex(null);
  };

  // 关闭编辑器
  const handleImageEditorClose = () => {
    if (continueQueueAfterSaveRef.current) {
      continueQueueAfterSaveRef.current = false;
      const next = pendingImageQueueRef.current.shift();
      if (next) {
        // 保持编辑器可见，直接载入下一张待编辑图片。
        setPendingImageUri(next);
        setEditingImageIndex(null);
        setImageEditorVisible(true);
        return;
      }
    }
    // 用户取消或队列已处理完：丢弃剩余图片并关闭。
    pendingImageQueueRef.current = [];
    setImageEditorVisible(false);
    setPendingImageUri(null);
    setEditingImageIndex(null);
  };

  // 删除图片；若它是本次编辑生成的缓存，立即清理明文副本。
  const handleRemoveImage = (index: number) => {
    // createTicket 尚未完成复制前，不能删除编辑器生成的源缓存。
    if (isSubmittingRef.current) return;
    const removedUri = images[index];
    if (removedUri) cleanupGeneratedDraftImages([removedUri]);
    setImages(prev => prev.filter((_, i) => i !== index));
  };

  const handleOrganizeWithLlm = async () => {
    if (organizeAbortRef.current) return;
    if (isRecognitionBusy()) {
      Toast.show({ type: 'info', text1: t("正在识别图片"), text2: t("识别完成后可使用 LLM 整理") });
      return;
    }
    if (!ocrText?.trim() && !title.trim() && !summary.trim() && !notes.trim()) {
      Toast.show({ type: 'info', text1: t("缺少可整理内容"), text2: t("请先完成智能识别或填写票据信息") });
      return;
    }
    if (isPrivate) {
      Toast.show({ type: 'info', text1: t("私密票据已锁定 LLM 整理"), text2: t("请在开启隐私票据前完成 LLM 整理") });
      return;
    }

    const abortController = new AbortController();
    organizeAbortRef.current = abortController;
    setIsOrganizing(true);
    try {
      const settings = await unifiedStorageService.getSettings();
      // 等待设置期间用户可能切换隐私开关；发送前再次确认，不能依赖闭包旧值。
      if (isPrivateRef.current || abortController.signal.aborted) return;
      if (!settings.llm?.enabled) throw new Error(t("请先在设置中启用 LLM 服务"));
      const result = await requestLlmTicketOrganization(settings.llm, {
        title,
        summary,
        location,
        notes,
        tags: tagNames,
        collectionCandidates: collections.map(collection => collection.name),
        ocrText: ocrText ?? undefined,
        isPrivate,
      }, abortController.signal);
      if (abortController.signal.aborted) return;
      if (result.title) setTitle(result.title);
      if (result.summary) setSummary(result.summary);
      if (result.location) setLocation(result.location);
      if (result.notes) setNotes(result.notes);
      if (result.tags) setTagNames(previous => [...new Set([...previous, ...result.tags!])]);
      if (result.collection && !collectionId) {
        const collection = collections.find(item => item.name.trim() === result.collection!.trim());
        if (collection) setCollectionId(collection.id);
      }
      Toast.show({ type: 'success', text1: t("已填充 LLM 整理结果"), text2: t("请确认后保存票据") });
    } catch (error) {
      if (abortController.signal.aborted) return;
      Toast.show({ type: 'error', text1: t("整理失败"), text2: error instanceof Error ? t(error.message) : t("请检查 LLM 服务配置") });
    } finally {
      if (organizeAbortRef.current === abortController) organizeAbortRef.current = null;
      setIsOrganizing(false);
    }
  };

  // 定位当前位置
  const handleLocate = async () => {
    const { status } = await Location.requestForegroundPermissionsAsync();
    if (status !== 'granted') {
      Toast.show({ type: 'error', text1: t("权限不足"), text2: t("需要位置权限才能定位") });
      return;
    }

    setIsLocating(true);
    try {
      const position = await Location.getCurrentPositionAsync({});
      const { latitude, longitude } = position.coords;

      const addresses = await Location.reverseGeocodeAsync({ latitude, longitude });
      if (addresses.length > 0) {
        const addr = addresses[0];
        const locationStr = [addr.city, addr.district, addr.street, addr.name]
          .filter(Boolean)
          .join('');
        setLocation(locationStr || `${latitude.toFixed(4)}, ${longitude.toFixed(4)}`);
      }
    } catch (error) {
      console.error('定位失败:', error);
      Toast.show({ type: 'error', text1: t("定位失败"), text2: t("请检查定位权限或手动输入地点") });
    } finally {
      setIsLocating(false);
    }
  };

  // 添加标签
  const handleAddTag = (tagName?: string) => {
    const trimmed = (tagName || tagInput).trim();
    if (trimmed && !tagNames.includes(trimmed)) {
      setTagNames(prev => [...prev, trimmed]);
      setTagInput('');
      setShowTagSuggestions(false);
      Keyboard.dismiss();
    }
  };

  // 删除标签
  const handleRemoveTag = (tag: string) => {
    setTagNames(prev => prev.filter(t => t !== tag));
  };

  // 添加推荐标签（从AI推荐列表点击添加）
  const handleAddSuggestedTag = (tag: string) => {
    if (!tagNames.includes(tag)) {
      setTagNames(prev => [...prev, tag]);
    }
    // 从推荐列表移除
    setSuggestedTags(prev => prev.filter(t => t !== tag));
  };

  // 忽略推荐标签
  const handleDismissSuggestedTag = (tag: string) => {
    setSuggestedTags(prev => prev.filter(t => t !== tag));
  };

  // 创建新合集
  const handleCreateCollection = async () => {
    const name = newCollectionName.trim();
    if (!name) {
      Toast.show({ type: 'info', text1: t("提示"), text2: t("请输入合集名称") });
      return;
    }

    setIsCreatingCollection(true);
    try {
      // 使用统一存储服务创建合集（会自动同步到云端）
      const newCollection = await unifiedStorageService.createCollection(name);

      // 刷新合集列表
      await loadCollections();

      // 设置选中新创建的合集
      setCollectionId(newCollection.id);
      setNewCollectionModalVisible(false);
      setNewCollectionName('');
      setCollectionModalVisible(false);
      Toast.show({ type: 'success', text1: t("成功"), text2: t("合集创建成功") });
    } catch (error) {
      console.error('创建合集失败:', error);
      Toast.show({ type: 'error', text1: t("错误"), text2: t("创建合集失败") });
    } finally {
      setIsCreatingCollection(false);
    }
  };

  // 提交票据：同步 ref 在首次异步密码检查前锁住入口，防止双击重复创建。
  const handleSubmit = async () => {
    if (isSubmittingRef.current) return;
    isSubmittingRef.current = true;
    setIsSubmitting(true);
    try {
      if (images.length === 0) {
        Toast.show({ type: 'info', text1: t("提示"), text2: t("请至少选择一张图片") });
        return;
      }

      if (!title.trim()) {
        Toast.show({ type: 'info', text1: t("提示"), text2: t("请输入票据标题") });
        return;
      }

      let structuredFields: ValidatedTicketStructuredFields;
      try {
        structuredFields = validateStructuredTicketFields(form, fieldDefinitions);
      } catch (error) {
        Toast.show({
          type: 'error',
          text1: t("请检查金额和自定义字段"),
          text2: error instanceof Error ? t(error.message) : t("输入格式不正确"),
        });
        return;
      }

      if (isPrivate) {
        const privacyStatus = await getPrivacyPasswordStatus();
        if (!privacyStatus.hasPassword) {
          Toast.show({ type: 'info', text1: t("请先设置隐私箱密码"), text2: t("设置完成后再保存私密票据") });
          router.push('/privacy-password');
          return;
        }
      }

      await doSubmit(structuredFields);
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  // 实际提交逻辑
  const doSubmit = async (structuredFields: ValidatedTicketStructuredFields) => {
    try {
      // 格式化日期
      const formatDate = (date: Date | null): string | undefined => {
        if (!date) return undefined;
        const year = date.getFullYear();
        const month = String(date.getMonth() + 1).padStart(2, '0');
        const day = String(date.getDate()).padStart(2, '0');
        return `${year}-${month}-${day}`;
      };

      // 获取选中的合集名称
      const selectedCollection = collections.find(c => c.id === collectionId);

      // 使用统一存储服务创建票据（本地优先）
      const result = await unifiedStorageService.createTicket(
        {
          title: title.trim(),
          summary: summary.trim() || undefined,
          ticketDate: formatDate(ticketDate),
          expiryDate: formatDate(expiryDate),
          location: location.trim() || undefined,
          notes: notes.trim() || undefined,
          ocrText: ocrText || undefined,
           collectionId: collectionId || undefined,
           collectionName: selectedCollection?.name,
           isPrivate: isPrivate,
           tags: tagNames.length > 0 ? tagNames : undefined,
          ...structuredFields.money,
          customFields: structuredFields.customFields,
        },
        images
      );

      if (result) {
        Toast.show({
          type: 'success',
          text1: t("保存成功"),
          text2: t("已保存到本地"),
        });
        // 入库时已复制到票据目录，这里只清理本次编辑生成的临时明文图。
        cleanupGeneratedDraftImages(images);
        // 保存成功后立即离开，避免延迟导航窗口内再次点击造成重复创建。
        router.replace('/');
      } else {
        Toast.show({ type: 'error', text1: t("保存失败"), text2: t("请重试") });
      }
    } catch (error) {
      console.error('创建票据异常:', error);
      const errorMessage = error instanceof Error ? t(error.message) : t("创建票据失败，请重试");
      Toast.show({ type: 'error', text1: t("保存失败"), text2: errorMessage });
    }
  };

  const selectedCollection = collections.find(c => c.id === collectionId);
  const cloudVisionEnabled = llmConfig?.enabled === true && llmConfig.vision?.enabled === true && !isPrivate;
  const collectionSectionProps: Omit<React.ComponentProps<typeof TicketCollectionSection>, 'mode'> = {
    theme,
    collections,
    selectedCollection,
    collectionId,
    collectionModalVisible,
    newCollectionModalVisible,
    newCollectionName,
    isCreatingCollection,
    onOpenCollectionModal: () => setCollectionModalVisible(true),
    onCloseCollectionModal: () => setCollectionModalVisible(false),
    onSelectCollection: setCollectionId,
    onOpenNewCollectionModal: () => {
      setCollectionModalVisible(false);
      setNewCollectionModalVisible(true);
    },
    onCloseNewCollectionModal: () => setNewCollectionModalVisible(false),
    onNewCollectionNameChange: setNewCollectionName,
    onCreateCollection: handleCreateCollection,
  };

  return (
    <Screen
      backgroundColor={theme.backgroundRoot}
      statusBarStyle={isDark ? 'light' : 'dark'}
      safeAreaEdges={['top']}
    >
      {/* Header */}
      <View style={styles.header}>
        <TouchableOpacity onPress={requestLeaveUpload} style={styles.backBtn} disabled={isSubmitting}>
          <FontAwesome6 name="chevron-left" size={16} color={theme.textPrimary} />
        </TouchableOpacity>
        <ThemedText variant="h4" color={theme.textPrimary}>{t("新建票据")}</ThemedText>
        <View style={{ width: 36 }} />
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
        <TicketImageSection
          theme={theme}
          images={images}
          isSubmitting={isSubmitting}
          isOcrLoading={isOcrLoading}
          isCloudRecognition={isCloudRecognition}
          isConfirmingVision={isConfirmingVision}
          ocrProgress={ocrProgress}
          cloudVisionEnabled={cloudVisionEnabled}
          hasOcrAttempted={hasOcrAttempted}
          maxImages={MAX_IMAGE_COUNT}
          onPickImage={handlePickImage}
          onTakePhoto={handleTakePhoto}
          onEditImage={handleEditImage}
          onRemoveImage={handleRemoveImage}
          onOcrStart={handleOcrStart}
          onLocalOcr={() => void handleOcrRecognize()}
          onOcrRetry={handleOcrRetry}
        />

        <TicketBasicInfoSection
          theme={theme}
          form={form}
          definitions={fieldDefinitions}
          isOrganizing={isOrganizing}
          isOcrLoading={isOcrLoading}
          isLocating={isLocating}
          onUpdateForm={updateForm}
          onOrganize={handleOrganizeWithLlm}
          onLocate={handleLocate}
          onShowTicketDatePicker={setShowTicketDatePicker}
          onShowExpiryDatePicker={setShowExpiryDatePicker}
        />

        <TicketTagsSection
          theme={theme}
          tagInput={tagInput}
          tagNames={tagNames}
          filteredTags={filteredTags}
          showTagSuggestions={showTagSuggestions}
          aiServiceEnabled={aiServiceEnabled}
          suggestedTags={suggestedTags}
          onTagInputChange={handleTagInputChange}
          onAddTag={handleAddTag}
          onRemoveTag={handleRemoveTag}
          onAddSuggestedTag={handleAddSuggestedTag}
          onDismissSuggestedTag={handleDismissSuggestedTag}
        />

        <TicketCollectionSection mode="selectorOnly" {...collectionSectionProps} />

        {/* 隐私设置 */}
        <View style={styles.section}>
          <View style={styles.switchRow}>
            <View style={styles.switchLabel}>
              <FontAwesome6 name="lock" size={16} color={theme.textSecondary} />
              <ThemedText variant="body" color={theme.textPrimary} style={{ marginLeft: 8 }}>
                {t("隐私票据")}</ThemedText>
            </View>
            <TouchableOpacity
              style={[styles.switch, isPrivate && styles.switchActive, (isOcrLoading || isOrganizing || isConfirmingVision) && { opacity: 0.5 }]}
               onPress={() => {
                // 状态更新函数可能被重复调用，ref 同步放在事件回调里保证只写一次。
                const next = !isPrivate;
                isPrivateRef.current = next;
                setIsPrivate(next);
               }}
              disabled={isOcrLoading || isOrganizing || isConfirmingVision}
              accessibilityRole="switch"
              accessibilityState={{ checked: isPrivate }}
              accessibilityLabel={t("隐私票据")}
            >
              <View style={[styles.switchThumb, isPrivate && styles.switchThumbActive]} />
            </TouchableOpacity>
          </View>
           <ThemedText variant="caption" color={theme.textMuted}>
             {t("隐私票据仅自己可见，需要密码才能查看")}</ThemedText>
        </View>

        {/* 提交按钮 */}
        <TouchableOpacity
          style={[styles.submitBtn, isSubmitting && styles.submitBtnDisabled]}
          onPress={handleSubmit}
          disabled={isSubmitting}
          accessibilityLabel={t("保存票据")}
        >
          {isSubmitting ? (
            <ActivityIndicator size="small" color={theme.onAccent} />
          ) : (
            <ThemedText variant="bodyMedium" color={theme.onAccent}>{t("保存票据")}</ThemedText>
          )}
        </TouchableOpacity>
      </ScrollView>

      <TicketDatePickers
        theme={theme}
        visible={{ ticket: showTicketDatePicker, expiry: showExpiryDatePicker }}
        onUpdateForm={updateForm}
        onCloseTicket={() => setShowTicketDatePicker(false)}
        onCloseExpiry={() => setShowExpiryDatePicker(false)}
      />

      <TicketCollectionSection mode="modalsOnly" {...collectionSectionProps} />

      {/* 图片编辑器 */}
      {pendingImageUri && (
        <ImageEditorModal
          key={pendingImageUri}
          visible={imageEditorVisible}
          imageUri={pendingImageUri}
          onClose={handleImageEditorClose}
          onSave={handleImageEditSave}
          mode="ticket"
        />
      )}

      {/* 云端多模态识别前的上传确认 */}
      <ConfirmDialog
        visible={visionConfirm !== null}
        title={t("允许上传票据图片？")}
        message={visionConfirm
          ? t("将把 {count} 张票据图片和已有文字发送到 {host}（模型：{model}）进行识别。服务商可能按其政策处理这些数据。", {
            count: visionConfirm.images.length,
            host: visionConfirm.host,
            model: visionConfirm.config.model,
          })
          : undefined}
        confirmLabel={t("允许并识别")}
        cancelLabel={t("取消")}
        onConfirm={confirmVisionRecognition}
        onCancel={closeVisionConfirmation}
      />

      {/* 放弃草稿确认 */}
      <ConfirmDialog
        visible={leaveConfirmVisible}
        title={t("放弃未保存的草稿？")}
        message={t("当前填写的内容尚未保存")}
        confirmLabel={t("放弃")}
        cancelLabel={t("继续编辑")}
        destructive
        onConfirm={() => {
          setLeaveConfirmVisible(false);
          leaveUpload();
        }}
        onCancel={() => setLeaveConfirmVisible(false)}
      />

    </Screen>
  );
}
