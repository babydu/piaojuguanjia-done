import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import {
  ScrollView,
  TouchableOpacity,
  View,
  TextInput,
  ActivityIndicator,
  Modal,
  Pressable,
  FlatList,
  Keyboard,
  Platform,
  BackHandler,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import DateTimePickerModal from 'react-native-modal-datetime-picker';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { Image } from 'expo-image';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import * as FileSystem from 'expo-file-system/legacy';
import { Spacing, BorderRadius } from '@/constants/theme';
import { COMMON_TAGS, getPresetTagLabel } from '@/constants/tags';
import { ImageEditorModal } from '@/components/ImageEditor';
import { ConfirmDialog } from '@/components/ui';
import { unifiedStorageService, type UserLlmConfig } from '@/services/local-storage';
import { createStyles } from './styles';
import { getLlmEndpointHost, recognizeTicketWithCloudVision } from '@/services/ai/CloudTicketRecognitionService';
import { requestLlmTicketOrganization } from '@/services/ai/UserAiService';
import { recognizeLocalOcrText } from '@/services/ai/LocalOcrService';
import { suggestTagsFromText } from '@/services/ai/LocalTagSuggester';
import { getPrivacyPasswordStatus } from '@/services/security/PrivacyPasswordService';
import { parseLocalDate } from '@/utils/dateParser';

interface Collection {
  id: string;
  name: string;
}

interface Tag {
  id: string;
  name: string;
}

interface OcrResult {
  text: string;
  ticketType: string;
  suggestedTitle: string;  // AI提炼的标题
  summary: string;  // AI生成的票据简介
  suggestedTags: string[];
  keyInfo: {
    title?: string;
    date?: string;
    location?: string;
    amount?: string;
    number?: string;
  };
}

// OCR识别超时时间（毫秒）
const OCR_TIMEOUT = 40000; // 40秒

// 常用标签推荐

/**
 * 解析OCR识别出的日期字符串，返回Date对象
 * 支持多种日期格式：
 * - YYYY年MM月DD日
 * - YYYY-MM-DD
 * - YYYY/MM/DD
 * - MM月DD日（默认当年）
 * - 其他常见格式
 */
const createStrictLocalDate = (year: number, month: number, day: number): Date | null => {
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
};

const parseDateFromOcr = (dateStr: string): Date | null => {
  if (!dateStr || typeof dateStr !== 'string') return null;

  const str = dateStr.trim();

  // 匹配 YYYY年MM月DD日 格式
  const chineseFormat = str.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (chineseFormat) {
    const year = parseInt(chineseFormat[1], 10);
    const month = parseInt(chineseFormat[2], 10);
    const day = parseInt(chineseFormat[3], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return createStrictLocalDate(year, month, day);
    }
  }

  // 匹配 YYYY-MM-DD 或 YYYY/MM/DD 格式
  const isoFormat = str.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoFormat) {
    const year = parseInt(isoFormat[1], 10);
    const month = parseInt(isoFormat[2], 10);
    const day = parseInt(isoFormat[3], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return createStrictLocalDate(year, month, day);
    }
  }

  // 匹配 MM月DD日 格式（默认当年）
  const shortChineseFormat = str.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*日?/);
  if (shortChineseFormat) {
    const currentYear = new Date().getFullYear();
    const month = parseInt(shortChineseFormat[1], 10);
    const day = parseInt(shortChineseFormat[2], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return createStrictLocalDate(currentYear, month, day);
    }
  }

  // 匹配 MM-DD 或 MM/DD 格式（默认当年）
  const shortFormat = str.match(/^(\d{1,2})[-/](\d{1,2})$/);
  if (shortFormat) {
    const currentYear = new Date().getFullYear();
    const month = parseInt(shortFormat[1], 10);
    const day = parseInt(shortFormat[2], 10);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return createStrictLocalDate(currentYear, month, day);
    }
  }

  // 仅接受严格的本地日期格式，避免 ISO 日期被按 UTC 解析后偏移一天。
  return parseLocalDate(str);
};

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

  // 表单
  const [title, setTitle] = useState('');
  const [summary, setSummary] = useState('');  // 票据简介（AI生成）
  const [ticketDate, setTicketDate] = useState<Date | null>(null);
  const [expiryDate, setExpiryDate] = useState<Date | null>(null);
  const [location, setLocation] = useState('');
  const [notes, setNotes] = useState('');
  const [ocrText, setOcrText] = useState<string | null>(null);
  const [tagNames, setTagNames] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [collectionId, setCollectionId] = useState<string | null>(null);
  const [isPrivate, setIsPrivate] = useState(false); // 隐私票据开关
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

  // 状态
  const [isSubmitting, setIsSubmitting] = useState(false);
  const isSubmittingRef = useRef(false);
  const [isOcrLoading, setIsOcrLoading] = useState(false);
  const [isCloudRecognition, setIsCloudRecognition] = useState(false);
  const [isConfirmingVision, setIsConfirmingVision] = useState(false);
  const [visionConfirm, setVisionConfirm] = useState<{ config: UserLlmConfig; images: string[]; host: string } | null>(null);
  const [leaveConfirmVisible, setLeaveConfirmVisible] = useState(false);
  const visionConfirmationPendingRef = useRef(false);
  const [isOrganizing, setIsOrganizing] = useState(false);
  const [isLocating, setIsLocating] = useState(false);
  const recognitionRunRef = useRef(0);
  const activeRecognitionAbortRef = useRef<AbortController | null>(null);
  const organizeAbortRef = useRef<AbortController | null>(null);

  // 设备ID（用于云端存储过滤）
  const [deviceId, setDeviceId] = useState<string | null>(null);

  // 当前OCR识别进度
  const [ocrProgress, setOcrProgress] = useState({ current: 0, total: 0 });
  // 是否已尝试过OCR识别
  const [hasOcrAttempted, setHasOcrAttempted] = useState(false);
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
    recognitionRunRef.current += 1;
    activeRecognitionAbortRef.current?.abort();
    activeRecognitionAbortRef.current = null;
    organizeAbortRef.current?.abort();
    organizeAbortRef.current = null;
    visionConfirmationPendingRef.current = false;
  }, [cleanupGeneratedDraftImages]);

  const hasUnsavedDraft = images.length > 0 || Boolean(
    title || summary || location || notes || ocrText || tagInput || tagNames.length || collectionId || ticketDate || expiryDate,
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

  // 从相册选择 - 选择后直接进入编辑器
  const handlePickImage = async () => {
    try {
      const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (status !== 'granted') {
        Toast.show({ type: 'error', text1: t("权限不足"), text2: t("需要相册权限才能选择图片") });
        return;
      }

      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: false, // 改为单选，每张图片单独编辑
        allowsEditing: false,
        quality: 0.9,
      });

      if (!result.canceled && result.assets[0]) {
        // 直接进入编辑器，自动扫描
        setPendingImageUri(result.assets[0].uri);
        setEditingImageIndex(null);
        setImageEditorVisible(true);
      }
    } catch {
      Toast.show({ type: 'error', text1: t("无法选择图片"), text2: t("请检查相册权限后重试") });
    }
  };

  // 编辑现有图片
  const handleEditImage = (index: number) => {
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
    } else {
      // 添加新图片
      setImages(prev => [...prev, editedUri].slice(0, 9));
    }
    setImageEditorVisible(false);
    setPendingImageUri(null);
    setEditingImageIndex(null);
  };

  // 关闭编辑器
  const handleImageEditorClose = () => {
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

  // OCR识别单张图片（仅设备端本地识别）
  const recognizeSingleImage = async (
    imageUri: string,
    abortSignal?: AbortSignal
  ): Promise<OcrResult | null> => {
    if (abortSignal?.aborted) return null;
    const text = await recognizeLocalOcrText(imageUri, abortSignal);
    if (abortSignal?.aborted) return null;
    return { text, ticketType: t("票据"), suggestedTitle: '', summary: '', suggestedTags: [], keyInfo: {} };
  };

  // OCR识别票据
  const handleOcrRecognize = async () => {
    if (images.length === 0) {
      Toast.show({ type: 'info', text1: t("提示"), text2: t("请先选择一张图片") });
      return;
    }
    if (activeRecognitionAbortRef.current) return;
    if (organizeAbortRef.current) {
      Toast.show({ type: 'info', text1: t("LLM 正在整理"), text2: t("整理完成后可继续识别") });
      return;
    }

    const runId = recognitionRunRef.current + 1;
    recognitionRunRef.current = runId;

    setIsOcrLoading(true);
    setHasOcrAttempted(true);
    setOcrProgress({ current: 0, total: images.length });

    const abortController = new AbortController();
    activeRecognitionAbortRef.current = abortController;
    const isCurrentRun = () => recognitionRunRef.current === runId && !abortController.signal.aborted;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let isCancelled = false;
    let currentRecognitionTask: Promise<OcrResult | null> | null = null;

    const startTimeout = () => {
      if (timeoutId) clearTimeout(timeoutId);
      timeoutId = setTimeout(() => {
        void (async () => {
          isCancelled = true;
          abortController.abort();
          // recognizeLocalOcrText 会透传取消并等待原生任务终态；确认后才允许重试。
          await currentRecognitionTask?.catch(() => undefined);
          if (recognitionRunRef.current !== runId) return;
          Toast.show({ type: 'error', text1: t("识别超时"), text2: t("识别时间过长，已停止本次识别") });
          setIsOcrLoading(false);
          setOcrProgress({ current: 0, total: 0 });
        })();
      }, OCR_TIMEOUT);
    };

    const clearTimeout_ = () => {
      if (timeoutId) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }
    };

    try {
      const allResults: OcrResult[] = [];

      for (let i = 0; i < images.length; i++) {
        if (isCancelled || !isCurrentRun()) break;

        setOcrProgress({ current: i + 1, total: images.length });
        startTimeout();

        try {
          currentRecognitionTask = recognizeSingleImage(images[i], abortController.signal);
          const result = await currentRecognitionTask;
          if (result) {
            allResults.push(result);
          }
        } catch (error) {
          console.warn('单张 OCR 识别失败:', error instanceof Error ? error.name : 'unknown');
        }
      }

      clearTimeout_();

      if (isCancelled) return;
      if (!isCurrentRun()) return;

      if (allResults.length === 0) {
        Toast.show({ type: 'error', text1: t("识别失败"), text2: t("未能识别任何图片") });
        return;
      }

      const mergedResult: OcrResult = {
        text: allResults.map(r => r.text).filter(Boolean).join('\n\n'),
        ticketType: allResults[0]?.ticketType || t("票据"),
        suggestedTitle: allResults.find(r => r.suggestedTitle)?.suggestedTitle || '',
        summary: allResults.find(r => r.summary)?.summary || '',
        suggestedTags: [...new Set(allResults.flatMap(r => r.suggestedTags || []))],
        keyInfo: {},
      };

      if (mergedResult.text) {
        const localSuggestions = suggestTagsFromText(
          mergedResult.text,
          existingTags.map(item => item.name),
          tagNames,
        );
        if (localSuggestions.length > 0) {
          mergedResult.suggestedTags = [...new Set([...mergedResult.suggestedTags, ...localSuggestions])];
        }
      }

      for (const result of allResults) {
        if (result.keyInfo) {
          if (!mergedResult.keyInfo.title && result.keyInfo.title) {
            mergedResult.keyInfo.title = result.keyInfo.title;
          }
          if (!mergedResult.keyInfo.date && result.keyInfo.date) {
            mergedResult.keyInfo.date = result.keyInfo.date;
          }
          if (!mergedResult.keyInfo.location && result.keyInfo.location) {
            mergedResult.keyInfo.location = result.keyInfo.location;
          }
          if (!mergedResult.keyInfo.amount && result.keyInfo.amount) {
            mergedResult.keyInfo.amount = result.keyInfo.amount;
          }
        }
      }

      if (mergedResult.suggestedTitle && !title) {
        setTitle(mergedResult.suggestedTitle);
      }
      if (mergedResult.summary && !summary) {
        setSummary(mergedResult.summary);
      }
      if (mergedResult.keyInfo?.location && !location) {
        setLocation(mergedResult.keyInfo.location);
      }
      if (mergedResult.keyInfo?.date && !ticketDate) {
        const parsedDate = parseDateFromOcr(mergedResult.keyInfo.date);
        if (parsedDate) setTicketDate(parsedDate);
      }
      if (mergedResult.suggestedTags.length > 0) {
        const newSuggestedTags = mergedResult.suggestedTags.filter(
          tag => !tagNames.includes(tag) && !suggestedTags.includes(tag)
        );
        if (newSuggestedTags.length > 0) setSuggestedTags(prev => [...prev, ...newSuggestedTags]);
      }
      if (mergedResult.text) {
        setOcrText(mergedResult.text);
        if (!notes) setNotes(mergedResult.text);
      }

      if (!isCurrentRun()) return;

      setHasOcrAttempted(true);

      const imageCount = allResults.length;
      const ocrSummary = t("已识别 {current}/{total} 张图片，识别为{type}", { current: imageCount, total: images.length, type: mergedResult.ticketType });
      Toast.show({
        type: 'success',
        text1: t("识别成功"),
        text2: ocrSummary,
      });
    } catch (error) {
      if (!isCurrentRun()) return;
      console.error('OCR识别失败:', error);
      // 根据错误类型提供不同的提示信息
      let errorMessage = t("设备端 OCR 无法识别图片");
      if (error instanceof Error) {
        if (error.message.includes('timeout')) {
          errorMessage = t("识别超时，请尝试使用更小的图片");
        } else if (error.message.includes('Memory') || error.message.includes('memory') || error.message.includes('内存')) {
          errorMessage = t("内存不足，请尝试使用更小的图片");
        } else if (error.message.includes('OCR 图片无法读取')) {
          errorMessage = t("OCR 图片无法读取");
        } else if (error.message.includes('Network')) {
          errorMessage = t("网络连接失败，请检查网络");
        } else if (error.message.includes(t("当前平台不支持"))) {
          errorMessage = t("当前设备不支持本地 OCR 识别，请改用已识别的文本");
        }
      }
      Toast.show({ type: 'error', text1: t("识别失败"), text2: errorMessage });
    } finally {
      clearTimeout_();
      if (activeRecognitionAbortRef.current === abortController) {
        activeRecognitionAbortRef.current = null;
      }
      if (recognitionRunRef.current === runId) {
        setIsOcrLoading(false);
        setOcrProgress({ current: 0, total: 0 });
      }
    }
  };

  const runCloudVisionRecognition = async (config: UserLlmConfig, imageSnapshot: string[]) => {
    if (activeRecognitionAbortRef.current || organizeAbortRef.current) return;
    const runId = recognitionRunRef.current + 1;
    recognitionRunRef.current = runId;
    const abortController = new AbortController();
    activeRecognitionAbortRef.current = abortController;
    const isCurrentRun = () => recognitionRunRef.current === runId && !abortController.signal.aborted;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let recognitionTask: Promise<Awaited<ReturnType<typeof recognizeTicketWithCloudVision>>> | null = null;

    setIsOcrLoading(true);
    setIsCloudRecognition(true);
    setHasOcrAttempted(true);
    setOcrProgress({ current: 1, total: imageSnapshot.length });
    timeoutId = setTimeout(() => {
      abortController.abort();
      void recognitionTask?.catch(() => undefined).then(() => {
        if (recognitionRunRef.current !== runId) return;
        Toast.show({ type: 'error', text1: t("识别超时"), text2: t("云端识别时间过长，已停止本次识别") });
      });
    }, 120_000);

    try {
      recognitionTask = recognizeTicketWithCloudVision(
        { ...config, timeoutMs: 120_000 },
        imageSnapshot,
        {
          title,
          summary,
          location,
          notes,
          tags: tagNames,
          collectionCandidates: collections.map(collection => collection.name),
          isPrivate: isPrivateRef.current,
        },
        abortController.signal,
      );
      const result = await recognitionTask;
      if (!isCurrentRun()) return;

      setOcrText(result.transcription);
      setTitle(current => current || result.organization.title || '');
      setSummary(current => current || result.organization.summary || '');
      setLocation(current => current || result.organization.location || '');
      setNotes(current => current || result.organization.notes || result.transcription);
      if (result.ticketDate) {
        const parsed = parseDateFromOcr(result.ticketDate);
        if (parsed) setTicketDate(current => current ?? parsed);
      }
      if (result.expiryDate) {
        const parsed = parseDateFromOcr(result.expiryDate);
        if (parsed) setExpiryDate(current => current ?? parsed);
      }
      const localSuggestions = suggestTagsFromText(result.transcription, existingTags.map(item => item.name), tagNames);
      const proposedTags = [...new Set([...(result.organization.tags ?? []), ...localSuggestions])];
      if (proposedTags.length > 0) setSuggestedTags(current => [...new Set([...current, ...proposedTags])]);
      if (result.organization.collection) {
        const collection = collections.find(item => item.name === result.organization.collection);
        if (collection) setCollectionId(current => current ?? collection.id);
      }

      const uncertainty = result.uncertainFields.length > 0 ? t("部分字段可能不准确，请核对后保存") : undefined;
      const warning = result.warnings[0];
      Toast.show({
        type: result.warnings.length > 0 || result.uncertainFields.length > 0 ? 'info' : 'success',
        text1: result.warnings.length > 0 || result.uncertainFields.length > 0 ? t("识别完成，请核对") : t("识别成功"),
        text2: warning ?? uncertainty ?? t("已填充多模态识别结果"),
      });
    } catch (error) {
      if (!isCurrentRun()) return;
      Toast.show({ type: 'error', text1: t("识别失败"), text2: error instanceof Error ? t(error.message) : t("请检查 LLM 服务配置") });
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
      if (activeRecognitionAbortRef.current === abortController) activeRecognitionAbortRef.current = null;
      if (recognitionRunRef.current === runId) {
        setIsOcrLoading(false);
        setIsCloudRecognition(false);
        setOcrProgress({ current: 0, total: 0 });
      }
    }
  };

  const handleOcrStart = () => {
    if (images.length === 0) {
      Toast.show({ type: 'info', text1: t("提示"), text2: t("请先选择一张图片") });
      return;
    }
    if (visionConfirmationPendingRef.current || activeRecognitionAbortRef.current) return;
    if (organizeAbortRef.current) {
      Toast.show({ type: 'info', text1: t("LLM 正在整理"), text2: t("整理完成后可继续识别") });
      return;
    }
    if (!llmConfig?.vision?.enabled || isPrivateRef.current) {
      void handleOcrRecognize();
      return;
    }
    if (!llmConfig.enabled) {
      Toast.show({ type: 'info', text1: t("LLM 服务未启用"), text2: t("可关闭多模态识别，或先在设置中启用 LLM 服务") });
      return;
    }

    let host: string;
    try {
      host = getLlmEndpointHost(llmConfig);
    } catch (error) {
      Toast.show({ type: 'error', text1: t("识别失败"), text2: error instanceof Error ? t(error.message) : t("请检查 LLM 服务配置") });
      return;
    }
    visionConfirmationPendingRef.current = true;
    setIsConfirmingVision(true);
    const configSnapshot = llmConfig;
    const imageSnapshot = [...images];
    setVisionConfirm({ config: configSnapshot, images: imageSnapshot, host });
  };

  const closeVisionConfirmation = () => {
    visionConfirmationPendingRef.current = false;
    setIsConfirmingVision(false);
    setVisionConfirm(null);
  };

  const confirmVisionRecognition = () => {
    const pending = visionConfirm;
    closeVisionConfirmation();
    if (!pending) return;
    if (isPrivateRef.current) {
      Toast.show({ type: 'info', text1: t("私密票据已锁定多模态识别"), text2: t("私密票据仅使用设备端本地 OCR") });
      return;
    }
    void runCloudVisionRecognition(pending.config, pending.images);
  };

  const handleOcrRetry = () => {
    handleOcrStart();
  };

  const handleOrganizeWithLlm = async () => {
    if (organizeAbortRef.current) return;
    if (activeRecognitionAbortRef.current) {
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

      if (isPrivate) {
        const privacyStatus = await getPrivacyPasswordStatus();
        if (!privacyStatus.hasPassword) {
          Toast.show({ type: 'info', text1: t("请先设置隐私箱密码"), text2: t("设置完成后再保存私密票据") });
          router.push('/privacy-password');
          return;
        }
      }

      await doSubmit();
    } finally {
      isSubmittingRef.current = false;
      setIsSubmitting(false);
    }
  };

  // 实际提交逻辑
  const doSubmit = async () => {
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
    } catch (error: any) {
      console.error('创建票据异常:', error);
      const errorMessage = error instanceof Error ? t(error.message) : t("创建票据失败，请重试");
      Toast.show({ type: 'error', text1: t("保存失败"), text2: errorMessage });
    }
  };

  const selectedCollection = collections.find(c => c.id === collectionId);
  const cloudVisionEnabled = llmConfig?.enabled === true && llmConfig.vision?.enabled === true && !isPrivate;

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
        {/* 图片选择区 */}
        <View style={styles.section}>
          <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.sectionTitle}>
            {t("票据图片 *")}</ThemedText>

          <View style={styles.imageRow}>
            {images.map((uri, index) => (
              <View key={`${index}-${uri}`} style={styles.imageWrapper}>
                <TouchableOpacity onPress={() => handleEditImage(index)} disabled={isSubmitting}>
                  <Image source={{ uri }} style={styles.previewImage} contentFit="cover" />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.editBtn}
                  onPress={() => handleEditImage(index)}
                  disabled={isSubmitting}
                >
                  <FontAwesome6 name="pen" size={10} color={theme.onAccent} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.removeBtn}
                  testID={`remove-image-${index}`}
                  onPress={() => handleRemoveImage(index)}
                  disabled={isSubmitting}
                >
                  <FontAwesome6 name="xmark" size={10} color={theme.backgroundDefault} />
                </TouchableOpacity>
              </View>
            ))}

            {images.length < 9 && (
              <>
                <TouchableOpacity style={styles.addImageBtn} onPress={handlePickImage} accessibilityLabel={t("从相册选择图片")}>
                  <FontAwesome6 name="images" size={20} color={theme.textMuted} />
                  <ThemedText variant="small" color={theme.textMuted} style={{ marginTop: 4 }}>{t("相册")}</ThemedText>
                </TouchableOpacity>
                <TouchableOpacity style={styles.addImageBtn} onPress={handleTakePhoto}>
                  <FontAwesome6 name="camera" size={20} color={theme.textMuted} />
                  <ThemedText variant="small" color={theme.textMuted} style={{ marginTop: 4 }}>{t("拍照")}</ThemedText>
                </TouchableOpacity>
              </>
            )}
          </View>

          {/* OCR识别按钮 */}
          {images.length > 0 && (
            <View style={styles.ocrButtonRow}>
              <TouchableOpacity
                style={[styles.ocrBtn, isOcrLoading && styles.ocrBtnLoading]}
                onPress={isOcrLoading ? undefined : handleOcrStart}
                disabled={isOcrLoading || isConfirmingVision}
              >
                {isOcrLoading ? (
                  <>
                    <ActivityIndicator size="small" color={theme.onAccent} />
                    <ThemedText variant="smallMedium" color={theme.onAccent} style={{ marginLeft: 8 }}>
                      {isCloudRecognition ? t("云端识别中...") : ocrProgress.total > 0 ? t("识别中 {current}/{total}", { current: ocrProgress.current, total: ocrProgress.total }) : t("识别中...")}
                    </ThemedText>
                  </>
                ) : (
                  <>
                    <FontAwesome6 name="wand-magic-sparkles" size={16} color={theme.onAccent} />
                    <ThemedText variant="smallMedium" color={theme.onAccent} style={{ marginLeft: 8 }}>
                      {cloudVisionEnabled ? t("云端多模态识别") : t("智能识别")}</ThemedText>
                  </>
                )}
              </TouchableOpacity>

              {cloudVisionEnabled && !isOcrLoading && (
                <TouchableOpacity
                  style={styles.retryBtn}
                  onPress={() => void handleOcrRecognize()}
                  disabled={isConfirmingVision}
                >
                  <FontAwesome6 name="mobile-screen-button" size={14} color={theme.accent} />
                  <ThemedText variant="smallMedium" color={theme.accent} style={{ marginLeft: 4 }}>
                    {t("使用本地 OCR")}</ThemedText>
                </TouchableOpacity>
              )}
              {!cloudVisionEnabled && hasOcrAttempted && !isOcrLoading && (
                <TouchableOpacity
                  style={styles.retryBtn}
                  onPress={handleOcrRetry}
                >
                  <FontAwesome6 name="rotate" size={14} color={theme.accent} />
                  <ThemedText variant="smallMedium" color={theme.accent} style={{ marginLeft: 4 }}>
                    {t("重试")}</ThemedText>
                </TouchableOpacity>
              )}
            </View>
          )}

          <ThemedText variant="caption" color={theme.textMuted}>
            {cloudVisionEnabled
              ? t("点击识别并确认后，图片和已有文字将发送到您配置的服务商；本地 OCR 不上传图片。")
              : t("本地 OCR 在设备上识别，不上传票据图片。")}</ThemedText>
          <ThemedText variant="caption" color={theme.textMuted} style={{ marginTop: 4 }}>
            {t("选择图片后会自动进入编辑器进行扫描和裁剪")}</ThemedText>
        </View>

        {/* 基本信息 */}
        <View style={styles.section}>
          <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.sectionTitle}>
            {t("基本信息")}</ThemedText>

          <TouchableOpacity
            style={[styles.ocrBtn, (isOrganizing || isOcrLoading) && styles.ocrBtnLoading]}
            onPress={handleOrganizeWithLlm}
            disabled={isOrganizing || isOcrLoading}
          >
            {isOrganizing ? <ActivityIndicator size="small" color={theme.onAccent} /> : <FontAwesome6 name="brain" size={16} color={theme.onAccent} />}
            <ThemedText variant="smallMedium" color={theme.onAccent} style={{ marginLeft: 8 }}>
              {isOrganizing ? t("正在生成整理建议...") : t("使用 LLM 整理票据")}
            </ThemedText>
          </TouchableOpacity>
          <ThemedText variant="caption" color={theme.textMuted} style={{ marginTop: 6 }}>
            {t("仅在点击后发送 OCR 文字和表单文字，不发送票据图片。")}</ThemedText>

          {/* 标题 */}
          <View style={styles.field}>
            <ThemedText variant="small" color={theme.textSecondary}>{t("标题 *")}</ThemedText>
            <TextInput
              style={styles.input}
              value={title}
              onChangeText={setTitle}
              placeholder={t("给票据起个名字")}
              placeholderTextColor={theme.textMuted}
            />
          </View>

          {/* 票据简介 */}
          <View style={styles.field}>
            <ThemedText variant="small" color={theme.textSecondary}>{t("简介")}</ThemedText>
            <TextInput
              style={[styles.input, styles.textArea]}
              value={summary}
              onChangeText={setSummary}
              placeholder={t("票据内容概述（可AI自动生成）")}
              placeholderTextColor={theme.textMuted}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
            />
            <ThemedText variant="caption" color={theme.textMuted} style={{ marginTop: 4 }}>
              {t("简介是对票据内容的整体梳理，方便快速了解票据信息")}</ThemedText>
          </View>

          {/* 票据日期 */}
          <View style={styles.field}>
            <ThemedText variant="small" color={theme.textSecondary}>{t("票据日期")}</ThemedText>
            <TouchableOpacity
              style={styles.datePickerButton}
              onPress={() => setShowTicketDatePicker(true)}
            >
              <FontAwesome6 name="calendar" size={14} color={theme.textMuted} style={styles.datePickerIcon} />
              <ThemedText variant="body" color={ticketDate ? theme.textPrimary : theme.textMuted}>
                {ticketDate ? `${ticketDate.getFullYear()}-${String(ticketDate.getMonth() + 1).padStart(2, '0')}-${String(ticketDate.getDate()).padStart(2, '0')}` : t("点击选择日期")}
              </ThemedText>
              <FontAwesome6 name="chevron-right" size={12} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          {/* 失效日期 */}
          <View style={styles.field}>
            <ThemedText variant="small" color={theme.textSecondary}>{t("有效期至")}</ThemedText>
            <TouchableOpacity
              style={styles.datePickerButton}
              onPress={() => setShowExpiryDatePicker(true)}
            >
              <FontAwesome6 name="clock" size={14} color={theme.textMuted} style={styles.datePickerIcon} />
              <ThemedText variant="body" color={expiryDate ? theme.textPrimary : theme.textMuted}>
                {expiryDate ? `${expiryDate.getFullYear()}-${String(expiryDate.getMonth() + 1).padStart(2, '0')}-${String(expiryDate.getDate()).padStart(2, '0')}` : t("点击选择有效期（可选）")}
              </ThemedText>
              <FontAwesome6 name="chevron-right" size={12} color={theme.textMuted} />
            </TouchableOpacity>
          </View>

          {/* 地点 */}
          <View style={styles.field}>
            <ThemedText variant="small" color={theme.textSecondary}>{t("地点")}</ThemedText>
            <View style={styles.locationRow}>
              <TextInput
                style={styles.locationInput}
                value={location}
                onChangeText={setLocation}
                placeholder={t("票据上的地点")}
                placeholderTextColor={theme.textMuted}
              />
              <TouchableOpacity
                style={styles.locateBtn}
                onPress={handleLocate}
                disabled={isLocating}
              >
                {isLocating ? (
                  <ActivityIndicator size="small" color={theme.accent} />
                ) : (
                  <FontAwesome6 name="location-crosshairs" size={16} color={theme.accent} />
                )}
              </TouchableOpacity>
            </View>
          </View>

          {/* 备注 */}
          <View style={styles.field}>
            <ThemedText variant="small" color={theme.textSecondary}>{t("备注")}</ThemedText>
            <TextInput
              style={[styles.input, styles.textArea]}
              value={notes}
              onChangeText={setNotes}
              placeholder={t("添加备注信息...")}
              placeholderTextColor={theme.textMuted}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
            />
          </View>
        </View>

        {/* 标签 */}
        <View style={styles.section}>
          <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.sectionTitle}>
            {t("标签")}</ThemedText>

          <View style={styles.tagInputRow}>
            <TextInput
              style={styles.tagInput}
              value={tagInput}
              onChangeText={handleTagInputChange}
              placeholder={t("输入标签")}
              placeholderTextColor={theme.textMuted}
              onSubmitEditing={() => handleAddTag()}
              returnKeyType="done"
            />
            <TouchableOpacity style={styles.addTagBtn} onPress={() => handleAddTag()}>
              <FontAwesome6 name="plus" size={16} color={theme.onAccent} />
            </TouchableOpacity>
          </View>

          {/* 标签建议 */}
          {showTagSuggestions && filteredTags.length > 0 && (
            <View style={styles.tagSuggestions}>
              {filteredTags.slice(0, 5).map(tag => (
                <TouchableOpacity
                  key={tag.id}
                  style={styles.tagSuggestionItem}
                  onPress={() => handleAddTag(tag.name)}
                >
                  <ThemedText variant="small" color={theme.accent}>{tag.name}</ThemedText>
                </TouchableOpacity>
              ))}
            </View>
          )}

          {/* 已选标签 */}
          {tagNames.length > 0 && (
            <View style={styles.tagList}>
              {tagNames.map((tag, index) => (
                <View key={`${tag}-${index}`} style={styles.tagItem}>
                  <ThemedText variant="small" color={theme.accent}>{getPresetTagLabel(tag, t)}</ThemedText>
                  <TouchableOpacity
                    onPress={() => handleRemoveTag(tag)}
                    hitSlop={{ top: 8, bottom: 8, left: 6, right: 6 }}
                    style={styles.tagRemoveBtn}
                  >
                    <FontAwesome6 name="xmark" size={12} color={theme.accent} />
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          )}

          {/* AI推荐标签（待选中状态）- 仅在AI服务开启时显示 */}
          {aiServiceEnabled && suggestedTags.length > 0 && (
            <View style={styles.suggestedTagsSection}>
              <View style={styles.suggestedTagsHeader}>
                <FontAwesome6 name="wand-magic-sparkles" size={12} color={theme.accent} />
                <ThemedText variant="caption" color={theme.accent} style={{ marginLeft: 4 }}>
                  {t("AI推荐标签")}</ThemedText>
              </View>
              <View style={styles.suggestedTagsList}>
                {suggestedTags.map((tag, index) => (
                  <View key={`${tag}-${index}`} style={styles.suggestedTagItem}>
                    <TouchableOpacity
                      style={styles.suggestedTagAdd}
                      onPress={() => handleAddSuggestedTag(tag)}
                    >
                      <FontAwesome6 name="plus" size={8} color={theme.accent} style={{ marginRight: 4 }} />
                      <ThemedText variant="small" color={theme.accent}>{tag}</ThemedText>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={styles.suggestedTagDismiss}
                      onPress={() => handleDismissSuggestedTag(tag)}
                    >
                      <FontAwesome6 name="xmark" size={8} color={theme.textMuted} />
                    </TouchableOpacity>
                  </View>
                ))}
              </View>
            </View>
          )}

          {/* 常用标签 */}
          <View style={styles.commonTagsRow}>
            <ThemedText variant="caption" color={theme.textMuted}>{t("常用:")}</ThemedText>
            {COMMON_TAGS.filter(tag => !tagNames.includes(tag.key)).slice(0, 4).map(tag => (
              <TouchableOpacity
                key={tag.id}
                style={styles.commonTagBtn}
                onPress={() => handleAddTag(tag.key)}
              >
                <ThemedText variant="caption" color={theme.textSecondary}>{getPresetTagLabel(tag.key, t)}</ThemedText>
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* 合集选择 */}
        <View style={styles.section}>
          <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.sectionTitle}>
            {t("合集（可选）")}</ThemedText>

          <TouchableOpacity
            style={styles.collectionSelector}
            onPress={() => setCollectionModalVisible(true)}
          >
            {selectedCollection ? (
              <>
                <FontAwesome6 name="folder" size={16} color={theme.accent} />
                <ThemedText variant="body" color={theme.textPrimary} style={{ marginLeft: 8 }}>
                  {selectedCollection.name}
                </ThemedText>
              </>
            ) : (
              <>
                <FontAwesome6 name="folder-plus" size={16} color={theme.textMuted} />
                <ThemedText variant="body" color={theme.textMuted} style={{ marginLeft: 8 }}>
                  {t("选择合集（可选）")}</ThemedText>
              </>
            )}
            <FontAwesome6 name="chevron-right" size={12} color={theme.textMuted} style={{ marginLeft: 'auto' }} />
          </TouchableOpacity>
        </View>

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

      {/* 日期选择器 */}
      <DateTimePickerModal
        isVisible={showTicketDatePicker}
        mode="date"
        display="inline"
        onConfirm={(date) => {
          setTicketDate(date);
          setShowTicketDatePicker(false);
        }}
        onCancel={() => setShowTicketDatePicker(false)}
        accentColor={theme.accent}
      />

      <DateTimePickerModal
        isVisible={showExpiryDatePicker}
        mode="date"
        display="inline"
        onConfirm={(date) => {
          setExpiryDate(date);
          setShowExpiryDatePicker(false);
        }}
        onCancel={() => setShowExpiryDatePicker(false)}
        accentColor={theme.accent}
      />

      {/* 合集选择Modal */}
      <Modal visible={collectionModalVisible} transparent animationType="slide" onRequestClose={() => setCollectionModalVisible(false)}>
        <Pressable style={styles.modalOverlay} onPress={() => setCollectionModalVisible(false)}>
          <View style={styles.modalContent}>
            <View style={styles.modalHeader}>
              <ThemedText variant="h4" color={theme.textPrimary}>{t("选择合集")}</ThemedText>
              <TouchableOpacity onPress={() => setCollectionModalVisible(false)}>
                <FontAwesome6 name="xmark" size={20} color={theme.textPrimary} />
              </TouchableOpacity>
            </View>

            <ScrollView>
              <TouchableOpacity
                style={styles.collectionItem}
                onPress={() => {
                  setCollectionId(null);
                  setCollectionModalVisible(false);
                }}
              >
                <FontAwesome6 name="folder-minus" size={20} color={theme.textMuted} />
                <ThemedText variant="body" color={theme.textMuted} style={{ marginLeft: 12 }}>
                  {t("不选择合集")}</ThemedText>
              </TouchableOpacity>

              {collections.map(collection => (
                <TouchableOpacity
                  key={collection.id}
                  style={[styles.collectionItem, collectionId === collection.id && styles.collectionItemActive]}
                  onPress={() => {
                    setCollectionId(collection.id);
                    setCollectionModalVisible(false);
                  }}
                >
                  <FontAwesome6
                    name="folder"
                    size={20}
                    color={collectionId === collection.id ? theme.accent : theme.textMuted}
                  />
                  <ThemedText
                    variant="body"
                    color={collectionId === collection.id ? theme.accent : theme.textPrimary}
                    style={{ marginLeft: 12 }}
                  >
                    {collection.name}
                  </ThemedText>
                  {collectionId === collection.id && (
                    <FontAwesome6 name="check" size={16} color={theme.accent} style={{ marginLeft: 'auto' }} />
                  )}
                </TouchableOpacity>
              ))}
            </ScrollView>

            <TouchableOpacity
              style={styles.createNewBtn}
              onPress={() => {
                setCollectionModalVisible(false);
                setNewCollectionModalVisible(true);
              }}
            >
              <FontAwesome6 name="plus" size={16} color={theme.onAccent} />
              <ThemedText variant="bodyMedium" color={theme.onAccent} style={{ marginLeft: 8 }}>
                {t("创建新合集")}</ThemedText>
            </TouchableOpacity>
          </View>
        </Pressable>
      </Modal>

      {/* 新建合集Modal */}
      <Modal visible={newCollectionModalVisible} transparent animationType="fade" onRequestClose={() => setNewCollectionModalVisible(false)}>
        <Pressable style={styles.modalOverlay} onPress={() => setNewCollectionModalVisible(false)}>
          <View style={styles.createModalContent}>
            <ThemedText variant="h4" color={theme.textPrimary}>{t("创建合集")}</ThemedText>
            <TextInput
              style={styles.createInput}
              value={newCollectionName}
              onChangeText={setNewCollectionName}
              placeholder={t("输入合集名称")}
              placeholderTextColor={theme.textMuted}
              autoFocus
            />
            <View style={styles.createModalBtns}>
              <TouchableOpacity
                style={styles.createModalCancelBtn}
                onPress={() => setNewCollectionModalVisible(false)}
              >
                <ThemedText variant="body" color={theme.textSecondary}>{t("取消")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.createModalConfirmBtn, isCreatingCollection && { opacity: 0.6 }]}
                onPress={handleCreateCollection}
                disabled={isCreatingCollection}
              >
                {isCreatingCollection ? (
                  <ActivityIndicator size="small" color={theme.onAccent} />
                ) : (
                  <ThemedText variant="bodyMedium" color={theme.onAccent}>{t("创建")}</ThemedText>
                )}
              </TouchableOpacity>
            </View>
          </View>
        </Pressable>
      </Modal>

      {/* 图片编辑器 */}
      {pendingImageUri && (
        <ImageEditorModal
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
