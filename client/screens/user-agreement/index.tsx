import { useI18n } from '@/contexts/I18nProvider';
import React, { useMemo } from 'react';
import { ScrollView, View } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { createStyles } from './styles';

export default function UserAgreementScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("用户服务协议")} />
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        <ThemedText variant="caption" color={theme.textMuted} style={styles.updateTime}>
          {t("生效日期：2026-08-24")}{'\n'}{t("更新日期：2026-11-30")}</ThemedText>

        <ThemedText variant="body" color={theme.textPrimary} style={styles.intro}>
          {t("欢迎使用票据管理App（以下简称&quot;本服务&quot;）。在使用本服务前，请您认真阅读并充分理解本协议全部内容。您实际使用本服务，即表示您已阅读、理解并同意受本协议约束。")}</ThemedText>

        <Section title={t("1. 协议范围与签约主体")} theme={theme} styles={styles}>
          <ThemedText variant="body" color={theme.textSecondary}>{t("1.1 本协议由您与本服务运营方（以下简称&quot;我们&quot;）之间订立。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("1.2 本协议适用于本服务的使用、票据管理、备份恢复等功能。")}</ThemedText>
        </Section>

        <Section title={t("2. 服务内容")} theme={theme} styles={styles}>
          <ThemedText variant="body" color={theme.textSecondary}>{t("2.1 本服务提供票据图片管理、设备端本地 OCR、标签与合集管理、搜索、回收站、隐私箱和备份恢复等功能。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("2.2 您可自行配置文字 LLM 和云端多模态服务。文字 LLM 在您点击后接收 OCR 与表单文字；云端多模态默认关闭，仅在您启用并逐次确认后接收票据图片和已有文字。私密票据禁止发送给这些服务。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("2.3 本地 OCR、文字 LLM 和多模态结果均仅供参考。您应自行核对金额、日期、证件号码、有效期等关键信息的准确性。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("2.3 所有功能均为免费提供，无付费或会员服务。")}</ThemedText>
        </Section>

        <Section title={t("3. 用户行为规范")} theme={theme} styles={styles}>
          <ThemedText variant="body" color={theme.textSecondary}>{t("3.1 您不得利用本服务从事违法违规活动，不得上传违法、侵权或有害内容。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("3.2 您不得通过爬虫、脚本、接口滥用等方式干扰服务正常运行。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("3.3 未经授权，您不得对本服务进行逆向、攻击或其他破坏行为。")}</ThemedText>
        </Section>

        <Section title={t("4. 数据与备份")} theme={theme} styles={styles}>
          <ThemedText variant="body" color={theme.textSecondary}>{t("4.1 票据业务数据默认保存在当前设备；WebDAV 是您可自主选择启用的额外备份方式，不是本地存储的替代品。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("4.2 启用文字 LLM 或云端多模态会产生对应网络传输，其数据处理以您配置服务商的隐私政策为准。请勿发送您无权共享或高度敏感的信息。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("4.3 因设备损坏、误删、网络异常等造成的数据损失风险，您应知悉并自行承担合理注意义务。")}</ThemedText>
        </Section>

        <Section title={t("5. 知识产权")} theme={theme} styles={styles}>
          <ThemedText variant="body" color={theme.textSecondary}>{t("5.1 本服务的软件、界面、文案、标识等知识产权归我们或合法权利人所有。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("5.2 未经许可，任何人不得复制、传播、改编或商业化使用。")}</ThemedText>
        </Section>

        <Section title={t("6. 责任限制")} theme={theme} styles={styles}>
          <ThemedText variant="body" color={theme.textSecondary}>{t("6.1 我们将尽合理努力保障服务稳定与安全，但不对不可抗力、第三方网络故障等导致的中断承担无限责任。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("6.2 在法律允许范围内，我们对间接损失、预期利益损失不承担责任。")}</ThemedText>
        </Section>

        <Section title={t("7. 协议变更与终止")} theme={theme} styles={styles}>
          <ThemedText variant="body" color={theme.textSecondary}>{t("7.1 我们可能根据业务与法规更新本协议，并通过应用内公告等方式告知。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("7.2 变更后您继续使用服务即视为接受更新内容。")}</ThemedText>
          <ThemedText variant="body" color={theme.textSecondary}>{t("7.3 若您不同意更新内容，可停止使用云端功能，或在应用内删除本地数据后卸载应用。")}</ThemedText>
        </Section>

        <Section title={t("8. 联系方式")} theme={theme} styles={styles}>
          <ThemedText variant="body" color={theme.textSecondary}>{t("如您对本协议有疑问，可通过&quot;设置-意见反馈&quot;联系我们。")}</ThemedText>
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
  const { t } = useI18n();
  return (
    <View style={styles.section}>
      <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.sectionTitle}>
        {title}
      </ThemedText>
      {children}
    </View>
  );
}
