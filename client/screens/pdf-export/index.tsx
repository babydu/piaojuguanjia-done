import { useI18n } from '@/contexts/I18nProvider';
import React, { useMemo, useState } from 'react';
import { ActivityIndicator, Platform, Switch, View } from 'react-native';
import { useSafeSearchParams } from '@/hooks/useSafeRouter';
import { FontAwesome6 } from '@expo/vector-icons';
import * as Sharing from 'expo-sharing';
import Toast from 'react-native-toast-message';
import { Screen } from '@/components/Screen';
import AppHeader from '@/components/AppHeader';
import { ThemedText } from '@/components/ThemedText';
import { PressableScale } from '@/components/Motion';
import { useAppOperation } from '@/contexts/AppOperationContext';
import { useTheme } from '@/hooks/useTheme';
import {
  cleanupOldPdfExports,
  deletePdfExportFile,
  exportTicketsToPdf,
  parsePdfTicketIds,
  sharePdfExport,
} from '@/services/export/PdfExportService';
import {
  DEFAULT_PDF_CONTENT,
  PDF_MARGINS,
  type PdfContentOptions,
  type PdfLayoutMode,
  type PdfMarginPreset,
} from '@/services/export/pdfLayout';
import { createStyles } from './styles';

const PDF_CACHE_CLEANUP_DELAY_MS = 60_000;

export default function PdfExportScreen() {
  const { t } = useI18n();
  const CONTENT_OPTIONS: Array<{
    key: keyof PdfContentOptions;
    label: string;
    description: string;
  }> = [
    { key: 'images', label: t("票据图片"), description: t("按原图片顺序导出，不裁剪票据内容") },
    { key: 'basicInfo', label: t("基本信息"), description: t("标题、日期、地点、合集和标签") },
    { key: 'ocrText', label: t("识别文本"), description: t("包含票据 OCR 识别结果") },
    { key: 'summary', label: t("分析摘要"), description: t("包含已有的智能分析或摘要") },
    { key: 'notes', label: t("备注"), description: t("包含手动填写的备注内容") },
  ];
  const LAYOUT_OPTIONS: Array<{ key: PdfLayoutMode; title: string; description: string }> = [
    { key: 'auto', title: t("智能排版"), description: t("图片与文字按 A4 自动分页，适合一般票据") },
    { key: 'id-card', title: t("证件正反面"), description: t("两张图片并排展示，长文本自动续页") },
  ];
  const MARGIN_OPTIONS: Array<{ key: PdfMarginPreset; label: string; description: string }> = [
    { key: 'compact', label: t("紧凑"), description: t("约 10 mm") },
    { key: 'standard', label: t("标准"), description: t("约 14 mm") },
    { key: 'loose', label: t("宽松"), description: t("约 20 mm") },
  ];
  const { theme, isDark } = useTheme();
  const { runExclusive } = useAppOperation();
  const { ticketIds } = useSafeSearchParams<{ ticketIds?: string | string[] }>();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const selection = useMemo(() => {
    try {
      return { ids: parsePdfTicketIds(ticketIds), error: null as string | null };
    } catch (error) {
      return { ids: [] as string[], error: error instanceof Error ? t(error.message) : t("所选票据无效") };
    }
  }, [t, ticketIds]);
  const [content, setContent] = useState<PdfContentOptions>(DEFAULT_PDF_CONTENT);
  const [layout, setLayout] = useState<PdfLayoutMode>('auto');
  const [margin, setMargin] = useState<PdfMarginPreset>('standard');
  const [exporting, setExporting] = useState(false);

  const hasContent = Object.values(content).some(Boolean);
  const canExport = Platform.OS === 'android' && selection.ids.length > 0 && !selection.error && hasContent && !exporting;

  const toggleContent = (key: keyof PdfContentOptions, value: boolean) => {
    setContent(current => ({ ...current, [key]: value }));
    if (key === 'images' && !value) setLayout('auto');
  };

  const handleExport = async () => {
    if (!canExport) return;
    setExporting(true);
    let exportedFileUri: string | null = null;
    try {
      if (!(await Sharing.isAvailableAsync())) {
        throw new Error(t("系统分享不可用，无法导出 PDF"));
      }
      void cleanupOldPdfExports();
      const result = await runExclusive(t("生成 PDF"), mutation =>
        exportTicketsToPdf(selection.ids, mutation, { content, layout, margin }),
      );
      exportedFileUri = result.uri;
      await sharePdfExport(result, () => Sharing.shareAsync(result.uri, {
        mimeType: 'application/pdf',
        UTI: 'com.adobe.pdf',
        dialogTitle: t("分享票据 PDF"),
      }));
      Toast.show({ type: 'success', text1: t("PDF 已生成"), text2: t("{count} 页，已打开系统分享", { count: result.pageCount }) });
    } catch (error) {
      Toast.show({
        type: 'error',
        text1: t("PDF 导出失败"),
        text2: error instanceof Error ? t(error.message) : t("请稍后重试"),
      });
    } finally {
      setExporting(false);
      if (exportedFileUri) {
        // 分享 Activity 返回后延迟清理，避免接收应用异步读取时遇到文件被提前删除。
        const fileUri = exportedFileUri;
        setTimeout(() => {
          void deletePdfExportFile(fileUri).catch(error => {
            console.warn('[PDF] 分享后清理缓存失败:', error);
          });
        }, PDF_CACHE_CLEANUP_DELAY_MS);
      }
    }
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader showBack title={t("导出 PDF")} />
      <View style={styles.content}>
        <ThemedText style={styles.summary}>
          {t("已选择 {count} 张票据，将在本机生成 A4 PDF，不会上传票据数据。", { count: selection.ids.length })}</ThemedText>

        <View style={styles.warning}>
          <FontAwesome6 name="triangle-exclamation" size={16} color={theme.warning} />
          <ThemedText style={styles.warningText}>
            {t("PDF 是未加密文件，分享后可能被其他应用读取。请谨慎选择接收应用；导出私密票据前需先解锁隐私箱。")}</ThemedText>
        </View>

        {selection.error ? <ThemedText style={styles.error}>{selection.error}</ThemedText> : null}

        {Platform.OS !== 'android' && (
          <ThemedText style={styles.error}>{t("当前版本仅在 Android 上提供本地 PDF 导出。")}</ThemedText>
        )}

        <View style={styles.section}>
          <ThemedText style={styles.sectionTitle}>{t("导出内容")}</ThemedText>
          <View style={styles.card}>
            {CONTENT_OPTIONS.map((option, index) => (
              <View
                key={option.key}
                style={[styles.optionRow, index === CONTENT_OPTIONS.length - 1 && styles.optionRowLast]}
              >
                <View style={{ flex: 1 }}>
                  <ThemedText style={styles.optionText}>{option.label}</ThemedText>
                  <ThemedText style={styles.optionDescription}>{option.description}</ThemedText>
                </View>
                <Switch
                  value={content[option.key]}
                  onValueChange={value => toggleContent(option.key, value)}
                  trackColor={{ true: theme.primary, false: theme.border }}
                  accessibilityLabel={t("导出{name}", { name: option.label })}
                />
              </View>
            ))}
          </View>
        </View>

        <View style={styles.section}>
          <ThemedText style={styles.sectionTitle}>{t("排版方式")}</ThemedText>
          <View style={styles.layoutRow}>
            {LAYOUT_OPTIONS.map(option => {
              const selected = layout === option.key;
              const disabled = option.key === 'id-card' && !content.images;
              return (
                <PressableScale
                  key={option.key}
                  style={[styles.layoutCard, selected && styles.layoutSelected, disabled && { opacity: 0.45 }]}
                  onPress={() => !disabled && setLayout(option.key)}
                  disabled={disabled}
                  accessibilityRole="radio"
                  accessibilityState={{ selected, disabled }}
                  accessibilityLabel={option.title}
                >
                  <FontAwesome6
                    name={option.key === 'auto' ? 'file-lines' : 'id-card'}
                    size={20}
                    color={selected ? theme.primary : theme.textMuted}
                  />
                  <ThemedText style={styles.layoutTitle}>{option.title}</ThemedText>
                  <ThemedText style={styles.layoutDescription}>{option.description}</ThemedText>
                </PressableScale>
              );
            })}
          </View>
        </View>

        <View style={styles.section}>
          <ThemedText style={styles.sectionTitle}>{t("纸张与留白")}</ThemedText>
          <ThemedText style={styles.sectionHint}>{t("A4 纵向（210 × 297 mm），上下左右使用相同页边距。")}</ThemedText>
          <View style={styles.segment}>
            {MARGIN_OPTIONS.map(option => (
              <PressableScale
                key={option.key}
                style={[styles.segmentItem, margin === option.key && styles.segmentSelected]}
                onPress={() => setMargin(option.key)}
                accessibilityRole="radio"
                accessibilityState={{ selected: margin === option.key }}
                accessibilityLabel={`${option.label}，${option.description}`}
              >
                <ThemedText style={[styles.segmentText, margin === option.key && { color: theme.primary, fontWeight: '600' }]}>
                  {option.label} · {PDF_MARGINS[option.key]}pt
                </ThemedText>
              </PressableScale>
            ))}
          </View>
        </View>

        {!hasContent && <ThemedText style={styles.error}>{t("请至少选择一项导出内容。")}</ThemedText>}

        <PressableScale
          style={[styles.exportButton, !canExport && styles.exportButtonDisabled]}
          onPress={handleExport}
          disabled={!canExport}
          accessibilityRole="button"
          accessibilityLabel={t("生成并分享 PDF")}
        >
          {exporting ? <ActivityIndicator color={theme.buttonPrimaryText} /> : <FontAwesome6 name="file-pdf" size={18} color={theme.buttonPrimaryText} />}
          <ThemedText style={styles.exportButtonText}>{exporting ? t("正在生成 PDF…") : t("生成并分享 PDF")}</ThemedText>
        </PressableScale>
      </View>
    </Screen>
  );
}
