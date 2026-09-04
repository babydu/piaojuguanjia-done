import React, { useMemo } from 'react';
import { ScrollView, View } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { createStyles } from './styles';

export default function PrivacyPolicyScreen() {
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title="隐私政策" />
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        <ThemedText variant="caption" color={theme.textMuted} style={styles.updateTime}>
          生效日期：2026-08-24{'\n'}更新日期：2026-08-24
        </ThemedText>

        <ThemedText variant="small" color={theme.textSecondary} style={styles.intro}>
          我们非常重视您的个人信息与隐私保护。本政策将说明我们如何收集、使用、存储、共享及保护您的个人信息，以及您享有的相关权利。
        </ThemedText>

        <Section title="1. 我们收集的信息" theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>1.1 本地存储信息：您上传的票据图片、OCR文本、标题、标签、分类、备注、时间地点等。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>1.2 设备信息：设备标识、操作日志、崩溃日志（用于安全与运维）。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>1.3 备份信息：您选择备份的数据将存储在您配置的位置（如WebDAV服务器），我们不会存储您的备份数据。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>1.4 位置信息：仅当您启用票据地点记录时，我们会获取设备的大致位置，用于在票据中记录地点信息；您可以随时在系统设置中关闭位置权限。</ThemedText>
        </Section>

        <Section title="2. 我们如何使用信息" theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>2.1 实现基础功能：票据管理、搜索、备份恢复。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>2.2 提供OCR能力：对票据图片进行文字识别（若您启用相关功能）。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>2.3 保障安全：风控识别、异常排查。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>2.4 服务优化：统计功能使用情况，改进产品体验。</ThemedText>
        </Section>

        <Section title="3. 信息存储与保护" theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>3.1 所有数据默认存储在您的本地设备，我们不会上传到云端。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>3.2 隐私箱密码由您设置，我们仅存储加密后的密码摘要，不存储明文密码。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>3.3 您可选择启用WebDAV备份功能，备份数据将存储在您配置的服务器上，我们无法访问这些数据。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>3.4 请妥善保管设备与密码，避免泄露。</ThemedText>
        </Section>

        <Section title="4. 信息共享与披露" theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>4.1 我们不会与任何第三方共享您的个人信息。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>4.2 除法律法规要求外，我们不会披露您的个人信息。</ThemedText>
        </Section>

        <Section title="5. 您的权利" theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>5.1 您有权访问、更正、删除您的相关信息。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>5.2 您有权关闭部分权限或功能，但可能影响对应服务体验。</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>5.3 您可通过&quot;设置-意见反馈&quot;联系我们行使权利。</ThemedText>
        </Section>

        <Section title="6. 未成年人保护" theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>若您为未成年人，请在监护人指导下阅读并使用本服务。我们建议监护人关注未成年人使用行为并进行必要指导。</ThemedText>
        </Section>

        <Section title="7. 政策更新" theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>我们可能根据法规和业务变化更新本政策。更新后将通过应用内公告等方式通知您。继续使用即视为您已知悉并同意更新后的政策。</ThemedText>
        </Section>

        <Section title="8. 联系我们" theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>您可通过&quot;设置-意见反馈&quot;提交隐私相关问题或投诉建议。</ThemedText>
        </Section>

        <View style={styles.footer} />
      </ScrollView>
    </Screen>
  );
}

function Section({ title, children, theme, styles }: {
  title: string;
  children: React.ReactNode;
  theme: any;
  styles: any
}) {
  return (
    <View style={styles.section}>
      <ThemedText variant="small" color={theme.textPrimary} style={styles.sectionTitle}>
        {title}
      </ThemedText>
      {children}
    </View>
  );
}
