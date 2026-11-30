import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo } from 'react';
import {
  ScrollView,
  TouchableOpacity,
  View,
  TextInput,
  ActivityIndicator,
  Linking,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import { ThemedView } from '@/components/ThemedView';
import AppHeader from '@/components/AppHeader';
import { Spacing, BorderRadius } from '@/constants/theme';
import { createStyles } from './styles';

export default function HelpScreen() {
  const { t } = useI18n();
  const FAQ_LIST = [
    { q: t("如何添加票据？"), a: t("点击首页的“+”按钮，可以拍照或从相册选择图片。系统会进入图片编辑器，您可以扫描、裁剪后再识别，也可以手动填写标题、日期、地点等。") },
    { q: t("如何使用OCR识别？"), a: t("在新建票据页面选择图片后点击“智能识别”，默认使用设备端本地 OCR，不上传票据图片。若已启用云端多模态，可点击“使用本地 OCR”随时切换回本地识别。") },
    { q: t("本地 OCR 和云端多模态有什么区别？"), a: t("本地 OCR 在设备上识别文字，隐私性更好；云端多模态由您配置的模型直接读取图片，更擅长版式、表格和语义整理，但不保证金额、日期、号码等逐字更准。两种结果都应核对原图。") },
    { q: t("云端多模态会上传哪些内容？"), a: t("该功能默认关闭。启用后，每次识别都会先确认；确认后才会把同一票据的 1 至 9 张图片和已有表单文字发送到设置中填写的服务商与模型。取消确认不会上传。") },
    { q: t("文字 LLM 会上传图片吗？"), a: t("不会。点击“使用 LLM 整理票据”只会发送 OCR 文本和已有表单文字到您配置的接口，不发送票据图片。私密票据禁止使用文字 LLM 和云端多模态。") },
    { q: t("如何关闭云端多模态？"), a: t("进入设置 > LLM 服务，关闭“启用云端多模态识别”并保存。关闭后仍可使用本地 OCR 和文字 LLM。") },
    { q: t("如何开启云端备份？"), a: t("进入设置 > WebDAV 备份，配置您自己的 WebDAV 服务。备份只会在您确认后发送到所配置的服务器。") },
    { q: t("如何保护隐私票据？"), a: t("可使用隐私箱保护敏感票据。访问时需要您设置的隐私密码或生物识别验证；私密票据不会发送给 LLM 或云端多模态服务。") },
    { q: t("如何导出票据？"), a: t("在数据备份页可以导出备份文件，支持加密保护。") },
    { q: t("个人版提供哪些功能？"), a: t("个人版以设备本地存储为核心，提供隐私箱、加密备份，以及由您自行配置和控制的 OCR、LLM 与 WebDAV 服务。") },
  ];
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [feedbackType, setFeedbackType] = useState<'bug' | 'suggestion' | 'other'>('suggestion');
  const [feedbackContent, setFeedbackContent] = useState('');
  const [contactInfo, setContactInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [expandedFaq, setExpandedFaq] = useState<number | null>(null);

  // 提交反馈
  const handleSubmitFeedback = async () => {
    if (!feedbackContent.trim()) {
      Toast.show({ type: 'error', text1: t("请输入反馈内容") });
      return;
    }

    try {
      setSubmitting(true);
      const subject = encodeURIComponent(t("票夹管家反馈：{type}", { type: feedbackType }));
      const feedbackBody = t("反馈类型：{type} {content}", {
        type: feedbackType,
        content: feedbackContent.trim(),
      }) + (contactInfo.trim() ? t("联系方式：{contact}", { contact: contactInfo.trim() }) : '');
      const body = encodeURIComponent(feedbackBody);
      await Linking.openURL(`mailto:?subject=${subject}&body=${body}`);
      Toast.show({ type: 'success', text1: t("已打开邮件客户端") });
    } catch {
      Toast.show({ type: 'error', text1: t("无法打开邮件客户端") });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("帮助与反馈")} />

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* 常见问题 */}
        <View style={styles.section}>
          <ThemedText style={styles.sectionTitle}>{t("常见问题")}</ThemedText>
          <View style={styles.faqList}>
            {FAQ_LIST.map((faq, index) => (
              <TouchableOpacity
                key={index}
                style={[styles.faqItem, expandedFaq === index && styles.faqItemExpanded]}
                onPress={() => setExpandedFaq(expandedFaq === index ? null : index)}
                activeOpacity={0.8}
              >
                <View style={styles.faqHeader}>
                  <FontAwesome6
                    name={expandedFaq === index ? 'chevron-down' : 'chevron-right'}
                    size={14}
                    color={theme.primary}
                  />
                  <ThemedText style={styles.faqQuestion}>{faq.q}</ThemedText>
                </View>
                {expandedFaq === index && (
                  <ThemedText style={styles.faqAnswer}>{faq.a}</ThemedText>
                )}
              </TouchableOpacity>
            ))}
          </View>
        </View>

        {/* 反馈表单 */}
        <View style={styles.section}>
          <ThemedText style={styles.sectionTitle}>{t("问题反馈")}</ThemedText>
          <ThemedView level="default" style={styles.feedbackCard}>
            {/* 反馈类型 */}
            <View style={styles.typeSelector}>
              {(['bug', 'suggestion', 'other'] as const).map((type) => {
                const labels = {
                  bug: t("问题反馈"),
                  suggestion: t("功能建议"),
                  other: t("其他"),
                };
                return (
                  <TouchableOpacity
                    key={type}
                    style={[
                      styles.typeButton,
                      feedbackType === type && styles.typeButtonActive,
                    ]}
                    onPress={() => setFeedbackType(type)}
                  >
                    <ThemedText
                      style={[
                        styles.typeButtonText,
                        feedbackType === type && styles.typeButtonTextActive,
                      ]}
                    >
                      {labels[type]}
                    </ThemedText>
                  </TouchableOpacity>
                );
              })}
            </View>

            {/* 反馈内容 */}
            <TextInput
              style={styles.textInput}
              placeholder={t("请详细描述您遇到的问题或建议...")}
              placeholderTextColor={theme.textMuted}
              value={feedbackContent}
              onChangeText={setFeedbackContent}
              multiline
              numberOfLines={6}
              textAlignVertical="top"
            />

            {/* 联系方式 */}
            <TextInput
              style={styles.contactInput}
              placeholder={t("联系方式（选填，便于我们回复您）")}
              placeholderTextColor={theme.textMuted}
              value={contactInfo}
              onChangeText={setContactInfo}
            />

            {/* 提交按钮 */}
            <TouchableOpacity
              style={[
                styles.submitButton,
                (!feedbackContent.trim() || submitting) && styles.submitButtonDisabled,
              ]}
              onPress={handleSubmitFeedback}
              disabled={!feedbackContent.trim() || submitting}
            >
              {submitting ? (
                <ActivityIndicator color="#FFFFFF" size="small" />
              ) : (
                <ThemedText style={styles.submitButtonText}>{t("提交反馈")}</ThemedText>
              )}
            </TouchableOpacity>
          </ThemedView>
        </View>

        {/* 提示信息 */}
        <View style={styles.tipSection}>
          <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
          <ThemedText style={styles.tipText}>
            {t("反馈将通过系统邮件客户端打开，是否发送由你决定；应用不会自动上传反馈内容。")}</ThemedText>
        </View>
      </ScrollView>
    </Screen>
  );
}
