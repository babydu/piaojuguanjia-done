import { useI18n } from '@/contexts/I18nProvider';
import React, { useMemo, useState } from 'react';
import {
  LayoutAnimation,
  Linking,
  Platform,
  ScrollView,
  UIManager,
  View,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import Toast from 'react-native-toast-message';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { PressableScale, useReducedMotion } from '@/components/Motion';
import { Button } from '@/components/ui/Button';
import { TextField } from '@/components/ui/TextField';
import { IconSize } from '@/constants/theme';
import { FEEDBACK_WEB_URL, SUPPORT_EMAIL } from '@/constants/support';
import { createStyles } from './styles';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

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
  const reducedMotion = useReducedMotion();
  const [feedbackType, setFeedbackType] = useState<'bug' | 'suggestion' | 'other'>('suggestion');
  const [feedbackContent, setFeedbackContent] = useState('');
  const [contactInfo, setContactInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [expandedFaq, setExpandedFaq] = useState<number | null>(null);

  const toggleFaq = (index: number) => {
    if (!reducedMotion) {
      LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    }
    setExpandedFaq(expandedFaq === index ? null : index);
  };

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
      // 官网反馈页上线后走网页表单，否则用系统邮件客户端打开预填草稿；应用本身不自动上传内容。
      const url = FEEDBACK_WEB_URL
        ? `${FEEDBACK_WEB_URL}?type=${encodeURIComponent(feedbackType)}&content=${encodeURIComponent(feedbackContent.trim())}&contact=${encodeURIComponent(contactInfo.trim())}`
        : `mailto:${SUPPORT_EMAIL}?subject=${subject}&body=${encodeURIComponent(feedbackBody)}`;
      await Linking.openURL(url);
      Toast.show({ type: 'success', text1: FEEDBACK_WEB_URL ? t("已打开反馈页面") : t("已打开邮件客户端") });
    } catch {
      // 设备没有邮件客户端时，下方提示里保留了邮箱地址，用户可以手动复制。
      Toast.show({ type: 'error', text1: FEEDBACK_WEB_URL ? t("无法打开反馈页面") : t("无法打开邮件客户端") });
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
          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>{t("常见问题")}</ThemedText>
          <View style={styles.faqList}>
            {FAQ_LIST.map((faq, index) => (
              <PressableScale
                key={faq.q}
                style={[styles.faqItem, expandedFaq === index && styles.faqItemExpanded]}
                onPress={() => toggleFaq(index)}
                pressedScale={0.99}
                accessibilityRole="button"
                accessibilityLabel={faq.q}
                accessibilityState={{ expanded: expandedFaq === index }}
              >
                <View style={styles.faqHeader}>
                  <FontAwesome6
                    name={expandedFaq === index ? 'chevron-down' : 'chevron-right'}
                    size={IconSize.sm}
                    color={theme.accent}
                  />
                  <ThemedText variant="smallMedium" color={theme.textPrimary} style={styles.faqQuestion}>{faq.q}</ThemedText>
                </View>
                {expandedFaq === index && (
                  <ThemedText variant="small" color={theme.textSecondary} style={styles.faqAnswer}>{faq.a}</ThemedText>
                )}
              </PressableScale>
            ))}
          </View>
        </View>

        {/* 反馈表单 */}
        <View style={styles.section}>
          <ThemedText variant="sectionTitle" color={theme.textMuted} style={styles.sectionTitle}>{t("问题反馈")}</ThemedText>
          <View style={styles.feedbackCard}>
            {/* 反馈类型 */}
            <View style={styles.typeSelector}>
              {(['bug', 'suggestion', 'other'] as const).map((type) => {
                const labels = {
                  bug: t("问题反馈"),
                  suggestion: t("功能建议"),
                  other: t("其他"),
                };
                const active = feedbackType === type;
                return (
                  <PressableScale
                    key={type}
                    style={[styles.typeButton, active && styles.typeButtonActive]}
                    onPress={() => setFeedbackType(type)}
                    accessibilityRole="button"
                    accessibilityLabel={labels[type]}
                    accessibilityState={{ selected: active }}
                  >
                    <ThemedText variant="smallMedium" color={active ? theme.accent : theme.textSecondary}>
                      {labels[type]}
                    </ThemedText>
                  </PressableScale>
                );
              })}
            </View>

            {/* 反馈内容 */}
            <TextField
              value={feedbackContent}
              onChangeText={setFeedbackContent}
              placeholder={t("请详细描述您遇到的问题或建议...")}
              multiline
              autoCapitalize="sentences"
            />

            {/* 联系方式 */}
            <TextField
              value={contactInfo}
              onChangeText={setContactInfo}
              placeholder={t("联系方式（选填，便于我们回复您）")}
            />

            {/* 提交按钮 */}
            <Button
              label={t("提交反馈")}
              onPress={handleSubmitFeedback}
              loading={submitting}
              disabled={!feedbackContent.trim()}
              fullWidth
            />
          </View>
        </View>

        {/* 提示信息 */}
        <View style={styles.tipSection}>
          <FontAwesome6 name="circle-info" size={IconSize.sm} color={theme.textMuted} />
          <View style={styles.tipBody}>
            <ThemedText variant="caption" color={theme.textMuted} style={styles.tipText}>
              {FEEDBACK_WEB_URL
                ? t("反馈将在浏览器打开官网反馈页面，是否提交由你决定；应用不会自动上传反馈内容。")
                : t("反馈将通过系统邮件客户端打开，是否发送由你决定；应用不会自动上传反馈内容。")}
            </ThemedText>
            {!FEEDBACK_WEB_URL && (
              <ThemedText variant="caption" color={theme.textSecondary} style={styles.tipText} selectable>
                {t("反馈邮箱：{email}", { email: SUPPORT_EMAIL })}
              </ThemedText>
            )}
            <ThemedText variant="caption" color={theme.textMuted} style={styles.tipText}>
              {t("请不要在反馈中包含票据图片、密码或其他敏感信息。")}
            </ThemedText>
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}
