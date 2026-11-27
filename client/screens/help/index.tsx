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

const FAQ_LIST = [
  {
    q: '如何添加票据？',
    a: '点击首页的"+"按钮，可以拍照或从相册选择图片。系统会自动识别票据信息，您也可以手动填写标题、日期、地点等。',
  },
  {
    q: '如何使用OCR识别？',
    a: '在新建票据页面，选择图片后点击"智能识别"按钮，系统会自动提取图片中的文字信息并填充到表单中。',
  },
  {
    q: '如何开启云端备份？',
    a: '进入设置 > 备份，配置您自己的 WebDAV 服务。备份会在您确认后上传加密数据。',
  },
  {
    q: '如何保护隐私票据？',
    a: '可使用隐私箱保护敏感票据。访问时需要您设置的隐私密码或生物识别验证。',
  },
  {
    q: '如何导出票据？',
    a: '在数据备份页可以导出备份文件，支持加密保护。',
  },
  {
    q: '个人版提供哪些功能？',
    a: '个人版以设备本地存储为核心，提供隐私箱、加密备份，以及由您自行配置和控制的 OCR、LLM 与 WebDAV 服务。',
  },
];

export default function HelpScreen() {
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
      Toast.show({ type: 'error', text1: '请输入反馈内容' });
      return;
    }

    try {
      setSubmitting(true);
      const subject = encodeURIComponent(`票夹管家反馈：${feedbackType}`);
      const body = encodeURIComponent(`反馈类型：${feedbackType}\n\n${feedbackContent.trim()}${contactInfo.trim() ? `\n\n联系方式：${contactInfo.trim()}` : ''}`);
      await Linking.openURL(`mailto:?subject=${subject}&body=${body}`);
      Toast.show({ type: 'success', text1: '已打开邮件客户端' });
    } catch {
      Toast.show({ type: 'error', text1: '无法打开邮件客户端' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title="帮助与反馈" />

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {/* 常见问题 */}
        <View style={styles.section}>
          <ThemedText style={styles.sectionTitle}>常见问题</ThemedText>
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
          <ThemedText style={styles.sectionTitle}>问题反馈</ThemedText>
          <ThemedView level="default" style={styles.feedbackCard}>
            {/* 反馈类型 */}
            <View style={styles.typeSelector}>
              {(['bug', 'suggestion', 'other'] as const).map((type) => {
                const labels = {
                  bug: '问题反馈',
                  suggestion: '功能建议',
                  other: '其他',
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
              placeholder="请详细描述您遇到的问题或建议..."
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
              placeholder="联系方式（选填，便于我们回复您）"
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
                <ThemedText style={styles.submitButtonText}>提交反馈</ThemedText>
              )}
            </TouchableOpacity>
          </ThemedView>
        </View>

        {/* 联系方式 */}
        <View style={styles.section}>
          <ThemedText style={styles.sectionTitle}>联系我们</ThemedText>
          <View style={styles.contactList}>
            <View style={styles.contactItem}>
              <View style={styles.contactIcon}>
                <FontAwesome6 name="envelope" size={18} color={theme.primary} />
              </View>
              <View style={styles.contactContent}>
                <ThemedText style={styles.contactLabel}>邮箱</ThemedText>
                {/* 反馈邮箱：发布前替换为你自己的邮箱地址（原个人邮箱已脱敏） */}
                <ThemedText style={styles.contactValue}>feedback@example.com</ThemedText>
              </View>
            </View>
          </View>
        </View>

        {/* 提示信息 */}
        <View style={styles.tipSection}>
          <FontAwesome6 name="circle-info" size={14} color={theme.textMuted} />
          <ThemedText style={styles.tipText}>
            我们会在1-3个工作日内处理您的反馈，如有需要会通过邮箱联系您
          </ThemedText>
        </View>
      </ScrollView>
    </Screen>
  );
}
