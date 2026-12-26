import { useEffect, useRef, useState } from 'react';
import type { Dispatch, RefObject, SetStateAction } from 'react';
import Toast from 'react-native-toast-message';
import { useI18n } from '@/contexts/I18nProvider';
import { unifiedStorageService, type UserLlmConfig } from '@/services/local-storage';
import { requestLlmTicketOrganization } from '@/services/ai/UserAiService';
import { getLlmEndpointHost, recognizeTicketWithCloudVision } from '@/services/ai/CloudTicketRecognitionService';
import { recognizeLocalOcrText } from '@/services/ai/LocalOcrService';
import { suggestTagsFromText } from '@/services/ai/LocalTagSuggester';
import type { TicketFormAction, TicketFormUpdate } from '../ticketFormReducer';
import { parseDateFromOcr } from '../ocrDateParser';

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

/** OCR识别超时时间（毫秒） */
const OCR_TIMEOUT = 40000; // 40秒

/** 云识别整体超时时间（毫秒） */
const CLOUD_RECOGNITION_TIMEOUT = 120_000;

/** 云端多模态识别前的上传确认请求快照。 */
export interface VisionConfirmRequest {
  config: UserLlmConfig;
  images: string[];
  host: string;
}

interface CollectionOption {
  id: string;
  name: string;
}

/** 识别结果回填与云识别请求所需的草稿快照。 */
interface DraftSnapshot {
  title: string;
  summary: string;
  location: string;
  notes: string;
  ocrText: string | null;
}

export interface UseTicketOcrOptions {
  images: string[];
  llmConfig: UserLlmConfig | null;
  /** 隐私开关的同步镜像，避免等待设置期间读到闭包旧值。 */
  isPrivateRef: RefObject<boolean>;
  /** 隐私开关的当前值；LLM 整理的前置判断与请求参数与之保持一致。 */
  isPrivate: boolean;
  collections: readonly CollectionOption[];
  collectionId: string | null;
  existingTagNames: string[];
  tagNames: string[];
  suggestedTags: string[];
  setSuggestedTags: Dispatch<SetStateAction<string[]>>;
  draft: DraftSnapshot;
  dispatchForm: Dispatch<TicketFormAction>;
  updateForm: (patch: TicketFormUpdate) => void;
  setOcrText: (value: string | null) => void;
}

/**
 * 票据识别协调器：封装设备端本地 OCR、云端多模态识别确认与重试，
 * 以及识别进度、加载态和结果回填；同时负责 LLM 整理入口（与识别互斥）。
 * 页面只负责触发和渲染。
 */
export function useTicketOcr({
  images,
  llmConfig,
  isPrivateRef,
  isPrivate,
  collections,
  collectionId,
  existingTagNames,
  tagNames,
  suggestedTags,
  setSuggestedTags,
  draft,
  dispatchForm,
  updateForm,
  setOcrText,
}: UseTicketOcrOptions) {
  const { t } = useI18n();

  const [isOcrLoading, setIsOcrLoading] = useState(false);
  const [isCloudRecognition, setIsCloudRecognition] = useState(false);
  const [isConfirmingVision, setIsConfirmingVision] = useState(false);
  const [visionConfirm, setVisionConfirm] = useState<VisionConfirmRequest | null>(null);
  // 当前OCR识别进度
  const [ocrProgress, setOcrProgress] = useState({ current: 0, total: 0 });
  // 是否已尝试过OCR识别
  const [hasOcrAttempted, setHasOcrAttempted] = useState(false);
  const [isOrganizing, setIsOrganizing] = useState(false);

  const visionConfirmationPendingRef = useRef(false);
  const recognitionRunRef = useRef(0);
  const activeRecognitionAbortRef = useRef<AbortController | null>(null);
  const organizeAbortRef = useRef<AbortController | null>(null);

  // 卸载时终止在途识别与整理，避免回填已卸载的表单。
  useEffect(() => () => {
    recognitionRunRef.current += 1;
    activeRecognitionAbortRef.current?.abort();
    activeRecognitionAbortRef.current = null;
    organizeAbortRef.current?.abort();
    organizeAbortRef.current = null;
    visionConfirmationPendingRef.current = false;
  }, []);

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
          existingTagNames,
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

      const parsedOcrDate = mergedResult.keyInfo?.date
        ? parseDateFromOcr(mergedResult.keyInfo.date)
        : null;
      dispatchForm({
        type: 'fillEmpty',
        patch: {
          ...(mergedResult.suggestedTitle ? { title: mergedResult.suggestedTitle } : {}),
          ...(mergedResult.summary ? { summary: mergedResult.summary } : {}),
          ...(mergedResult.keyInfo?.location ? { location: mergedResult.keyInfo.location } : {}),
          ...(parsedOcrDate ? { ticketDate: parsedOcrDate } : {}),
          ...(mergedResult.text ? { notes: mergedResult.text } : {}),
        },
      });
      if (mergedResult.keyInfo?.amount !== undefined && mergedResult.keyInfo.amount !== null) {
        dispatchForm({ type: 'prefillOcrAmount', value: mergedResult.keyInfo.amount });
      }
      if (mergedResult.suggestedTags.length > 0) {
        const newSuggestedTags = mergedResult.suggestedTags.filter(
          tag => !tagNames.includes(tag) && !suggestedTags.includes(tag)
        );
        if (newSuggestedTags.length > 0) setSuggestedTags(prev => [...prev, ...newSuggestedTags]);
      }
      if (mergedResult.text) {
        setOcrText(mergedResult.text);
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
    }, CLOUD_RECOGNITION_TIMEOUT);

    try {
      recognitionTask = recognizeTicketWithCloudVision(
        { ...config, timeoutMs: CLOUD_RECOGNITION_TIMEOUT },
        imageSnapshot,
        {
          title: draft.title,
          summary: draft.summary,
          location: draft.location,
          notes: draft.notes,
          tags: tagNames,
          collectionCandidates: collections.map(collection => collection.name),
          isPrivate: isPrivateRef.current,
        },
        abortController.signal,
      );
      const result = await recognitionTask;
      if (!isCurrentRun()) return;

      setOcrText(result.transcription);
      const parsedTicketDate = result.ticketDate ? parseDateFromOcr(result.ticketDate) : null;
      const parsedExpiryDate = result.expiryDate ? parseDateFromOcr(result.expiryDate) : null;
      const recognizedCollection = result.organization.collection
        ? collections.find(item => item.name === result.organization.collection)
        : undefined;
      dispatchForm({
        type: 'fillEmpty',
        patch: {
          title: result.organization.title || '',
          summary: result.organization.summary || '',
          location: result.organization.location || '',
          notes: result.organization.notes || result.transcription,
          ...(parsedTicketDate ? { ticketDate: parsedTicketDate } : {}),
          ...(parsedExpiryDate ? { expiryDate: parsedExpiryDate } : {}),
          ...(recognizedCollection ? { collectionId: recognizedCollection.id } : {}),
        },
      });
      if (result.amount !== undefined && result.amount !== null) {
        dispatchForm({ type: 'prefillOcrAmount', value: result.amount });
      }
      const localSuggestions = suggestTagsFromText(result.transcription, existingTagNames, tagNames);
      const proposedTags = [...new Set([...(result.organization.tags ?? []), ...localSuggestions])];
      if (proposedTags.length > 0) setSuggestedTags(current => [...new Set([...current, ...proposedTags])]);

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

  /** 识别是否正在进行；LLM 整理入口用它做互斥判断。 */
  const isRecognitionBusy = () => activeRecognitionAbortRef.current !== null;

  const handleOrganizeWithLlm = async () => {
    if (organizeAbortRef.current) return;
    if (isRecognitionBusy()) {
      Toast.show({ type: 'info', text1: t("正在识别图片"), text2: t("识别完成后可使用 LLM 整理") });
      return;
    }
    if (!draft.ocrText?.trim() && !draft.title.trim() && !draft.summary.trim() && !draft.notes.trim()) {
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
        title: draft.title,
        summary: draft.summary,
        location: draft.location,
        notes: draft.notes,
        tags: tagNames,
        collectionCandidates: collections.map(collection => collection.name),
        ocrText: draft.ocrText ?? undefined,
        isPrivate,
      }, abortController.signal);
      if (abortController.signal.aborted) return;
      if (result.title) updateForm({ title: result.title });
      if (result.summary) updateForm({ summary: result.summary });
      if (result.location) updateForm({ location: result.location });
      if (result.notes) updateForm({ notes: result.notes });
      if (result.tags) updateForm(current => ({ tagNames: [...new Set([...current.tagNames, ...result.tags!])] }));
      if (result.collection && !collectionId) {
        const collection = collections.find(item => item.name.trim() === result.collection!.trim());
        if (collection) updateForm({ collectionId: collection.id });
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

  return {
    isOcrLoading,
    isCloudRecognition,
    isConfirmingVision,
    visionConfirm,
    ocrProgress,
    hasOcrAttempted,
    isOrganizing,
    isRecognitionBusy,
    handleOcrStart,
    handleOcrRecognize,
    handleOcrRetry,
    handleOrganizeWithLlm,
    closeVisionConfirmation,
    confirmVisionRecognition,
  };
}
