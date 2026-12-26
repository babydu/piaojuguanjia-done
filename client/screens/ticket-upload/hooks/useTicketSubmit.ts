import { useState } from 'react';
import type { RefObject } from 'react';
import Toast from 'react-native-toast-message';
import { useI18n } from '@/contexts/I18nProvider';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { unifiedStorageService } from '@/services/local-storage';
import type { TicketFieldDefinition } from '@/services/ticket-fields/ticketFields';
import { getPrivacyPasswordStatus } from '@/services/security/PrivacyPasswordService';
import {
  validateStructuredTicketFields,
  type TicketFormState,
  type ValidatedTicketStructuredFields,
} from '../ticketFormReducer';

interface CollectionOption {
  id: string;
  name: string;
}

export interface UseTicketSubmitOptions {
  images: string[];
  form: TicketFormState;
  fieldDefinitions: readonly TicketFieldDefinition[];
  collections: readonly CollectionOption[];
  /** 提交中的同步标记；首次异步密码检查前即锁住入口，防止双击重复创建。 */
  isSubmittingRef: RefObject<boolean>;
  /** 入库后清理本次在编辑器中生成的临时明文图。 */
  cleanupGeneratedDraftImages: (uris?: Iterable<string>) => void;
}

/**
 * 票据提交：校验图片、标题与结构化字段，私密票据先检查密码，
 * 再通过统一存储服务落库并在成功后清理草稿图、离开页面。
 */
export function useTicketSubmit({
  images,
  form,
  fieldDefinitions,
  collections,
  isSubmittingRef,
  cleanupGeneratedDraftImages,
}: UseTicketSubmitOptions) {
  const { t } = useI18n();
  const router = useSafeRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);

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
      const selectedCollection = collections.find(c => c.id === form.collectionId);

      // 使用统一存储服务创建票据（本地优先）
      const result = await unifiedStorageService.createTicket(
        {
          title: form.title.trim(),
          summary: form.summary.trim() || undefined,
          ticketDate: formatDate(form.ticketDate),
          expiryDate: formatDate(form.expiryDate),
          location: form.location.trim() || undefined,
          notes: form.notes.trim() || undefined,
          ocrText: form.ocrText || undefined,
          collectionId: form.collectionId || undefined,
          collectionName: selectedCollection?.name,
          isPrivate: form.isPrivate,
          tags: form.tagNames.length > 0 ? form.tagNames : undefined,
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

      if (!form.title.trim()) {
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

      if (form.isPrivate) {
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

  return { isSubmitting, handleSubmit };
}
