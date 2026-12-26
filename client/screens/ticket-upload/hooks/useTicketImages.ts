import { useCallback, useRef, useState } from 'react';
import type { RefObject } from 'react';
import Toast from 'react-native-toast-message';
import * as ImagePicker from 'expo-image-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { useI18n } from '@/contexts/I18nProvider';

/** 单张票据最多可录入的图片数，与图片区域的新增入口保持一致。 */
export const MAX_IMAGE_COUNT = 9;

export interface UseTicketImagesOptions {
  /** 提交中的同步标记：createTicket 复制完成前禁止删除编辑器生成的源缓存。 */
  isSubmittingRef: RefObject<boolean>;
}

/**
 * 票据图片采集与编辑器队列：负责相册/拍照、逐张编辑、编辑结果落库、
 * 删除与本次生成的缓存草稿图清理。识别流程由页面另行协调。
 */
export function useTicketImages({ isSubmittingRef }: UseTicketImagesOptions) {
  const { t } = useI18n();

  const [images, setImages] = useState<string[]>([]);

  // 图片编辑器状态
  const [imageEditorVisible, setImageEditorVisible] = useState(false);
  const [pendingImageUri, setPendingImageUri] = useState<string | null>(null); // 待编辑的新图片
  const [editingImageIndex, setEditingImageIndex] = useState<number | null>(null); // 编辑现有图片的索引
  // 多选后逐张进入编辑器：队列保存尚未编辑的图片，保存成功后自动切到下一张。
  const pendingImageQueueRef = useRef<string[]>([]);
  // 仅当上一张成功保存时才继续队列；用户取消则丢弃剩余待编辑图片。
  const continueQueueAfterSaveRef = useRef(false);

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

  return {
    images,
    maxImageCount: MAX_IMAGE_COUNT,
    imageEditorVisible,
    pendingImageUri,
    editingImageIndex,
    handleTakePhoto,
    handlePickImage,
    handleEditImage,
    handleImageEditSave,
    handleImageEditorClose,
    handleRemoveImage,
    cleanupGeneratedDraftImages,
  };
}
