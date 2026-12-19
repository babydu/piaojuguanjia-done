import React, { useMemo } from 'react';
import { ActivityIndicator, TouchableOpacity, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { useI18n } from '@/contexts/I18nProvider';
import { ThemedText } from '@/components/ThemedText';
import type { Theme } from '@/constants/theme';
import { createStyles } from './styles';

interface Props {
  theme: Theme;
  images: string[];
  isSubmitting: boolean;
  isOcrLoading: boolean;
  isCloudRecognition: boolean;
  isConfirmingVision: boolean;
  ocrProgress: { current: number; total: number };
  cloudVisionEnabled: boolean;
  hasOcrAttempted: boolean;
  maxImages: number;
  onPickImage: () => void;
  onTakePhoto: () => void;
  onEditImage: (index: number) => void;
  onRemoveImage: (index: number) => void;
  onOcrStart: () => void;
  onLocalOcr: () => void;
  onOcrRetry: () => void;
}

/** 图片选择、预览与 OCR 操作；识别流程和图片缓存仍由上传页协调。 */
export function TicketImageSection({
  theme,
  images,
  isSubmitting,
  isOcrLoading,
  isCloudRecognition,
  isConfirmingVision,
  ocrProgress,
  cloudVisionEnabled,
  hasOcrAttempted,
  maxImages,
  onPickImage,
  onTakePhoto,
  onEditImage,
  onRemoveImage,
  onOcrStart,
  onLocalOcr,
  onOcrRetry,
}: Props) {
  const { t } = useI18n();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <View style={styles.section}>
      <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.sectionTitle}>
        {t("票据图片 *")}
      </ThemedText>

      <View style={styles.imageRow}>
        {images.map((uri, index) => (
          <View key={`${index}-${uri}`} style={styles.imageWrapper}>
            <TouchableOpacity onPress={() => onEditImage(index)} disabled={isSubmitting}>
              <Image source={{ uri }} style={styles.previewImage} contentFit="cover" />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.editBtn}
              onPress={() => onEditImage(index)}
              disabled={isSubmitting}
            >
              <FontAwesome6 name="pen" size={10} color={theme.onAccent} />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.removeBtn}
              testID={`remove-image-${index}`}
              onPress={() => onRemoveImage(index)}
              disabled={isSubmitting}
            >
              <FontAwesome6 name="xmark" size={10} color={theme.backgroundDefault} />
            </TouchableOpacity>
          </View>
        ))}

        {images.length < maxImages && (
          <>
            <TouchableOpacity style={styles.addImageBtn} onPress={onPickImage} accessibilityLabel={t("从相册选择图片")}>
              <FontAwesome6 name="images" size={20} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={{ marginTop: 4 }}>{t("相册")}</ThemedText>
            </TouchableOpacity>
            <TouchableOpacity style={styles.addImageBtn} onPress={onTakePhoto}>
              <FontAwesome6 name="camera" size={20} color={theme.textMuted} />
              <ThemedText variant="small" color={theme.textMuted} style={{ marginTop: 4 }}>{t("拍照")}</ThemedText>
            </TouchableOpacity>
          </>
        )}
      </View>

      {images.length > 0 && (
        <View style={styles.ocrButtonRow}>
          <TouchableOpacity
            style={[styles.ocrBtn, isOcrLoading && styles.ocrBtnLoading]}
            onPress={isOcrLoading ? undefined : onOcrStart}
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
                  {cloudVisionEnabled ? t("云端多模态识别") : t("智能识别")}
                </ThemedText>
              </>
            )}
          </TouchableOpacity>

          {cloudVisionEnabled && !isOcrLoading && (
            <TouchableOpacity
              style={styles.retryBtn}
              onPress={onLocalOcr}
              disabled={isConfirmingVision}
            >
              <FontAwesome6 name="mobile-screen-button" size={14} color={theme.accent} />
              <ThemedText variant="smallMedium" color={theme.accent} style={{ marginLeft: 4 }}>
                {t("使用本地 OCR")}
              </ThemedText>
            </TouchableOpacity>
          )}
          {!cloudVisionEnabled && hasOcrAttempted && !isOcrLoading && (
            <TouchableOpacity style={styles.retryBtn} onPress={onOcrRetry}>
              <FontAwesome6 name="rotate" size={14} color={theme.accent} />
              <ThemedText variant="smallMedium" color={theme.accent} style={{ marginLeft: 4 }}>
                {t("重试")}
              </ThemedText>
            </TouchableOpacity>
          )}
        </View>
      )}

      <ThemedText variant="caption" color={theme.textMuted}>
        {cloudVisionEnabled
          ? t("点击识别并确认后，图片和已有文字将发送到您配置的服务商；本地 OCR 不上传图片。")
          : t("本地 OCR 在设备上识别，不上传票据图片。")}
      </ThemedText>
      <ThemedText variant="caption" color={theme.textMuted} style={{ marginTop: 4 }}>
        {t("可一次选择多张（最多 {max} 张），选择后会逐张进入编辑器进行扫描和裁剪", { max: maxImages })}
      </ThemedText>
    </View>
  );
}
