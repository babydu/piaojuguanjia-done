import { useI18n } from '@/contexts/I18nProvider';
import React, { useMemo } from 'react';
import { ScrollView, View } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { createStyles } from './styles';

export default function PrivacyPolicyScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("隐私政策")} />
      <ScrollView style={styles.container} contentContainerStyle={styles.content}>
        <ThemedText variant="caption" color={theme.textMuted} style={styles.updateTime}>
          {t("生效日期：2026-11-30")}{'\n'}{t("更新日期：2026-12-25")}</ThemedText>

        <ThemedText variant="small" color={theme.textSecondary} style={styles.intro}>
          {t("我们重视您的个人信息与隐私保护。本政策说明票夹管家如何处理设备上的票据数据，以及您在启用文字大模型、云端多模态识别或 WebDAV 备份时的数据传输行为。")}</ThemedText>

        <Section title={t("1. 我们处理的信息")} theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>{t("1.1 本地票据数据：您添加的票据图片、OCR 文本、标题、标签、合集、备注、日期、地点和隐私状态。这些数据默认保存在当前设备。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("1.2 权限相关信息：相机和相册权限用于添加票据图片；位置权限仅在您主动点击定位时使用。拒绝授权不会影响其他本地功能。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("1.3 本应用不设账号系统，不接入广告或使用统计 SDK，也不会自动上传您的票据、崩溃日志或反馈内容。")}</ThemedText>
        </Section>

        <Section title={t("2. 本地 OCR 与云端识别的区别")} theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>{t("2.1 本地 OCR 默认在您的设备上处理票据图片，不向网络发送图片。识别文本和结果会保存在本地，供您核对、编辑和搜索。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("2.2 文字 LLM 整理：仅在您点击“使用 LLM 整理票据”后，应用才会将 OCR 文本以及您填写的标题、简介、地点、备注、标签和已有合集候选发送到您在设置中配置的 OpenAI 兼容接口。该功能不发送票据图片。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("2.3 云端多模态识别：此功能默认关闭。启用后，每次点击识别仍会单独征得您的确认；确认后，应用会将同一票据的 1 至 9 张图片和已有表单文字发送到您配置的服务商与模型。图片会先重新编码为 JPEG 并尽量移除 EXIF 元数据，请求结束后会清理生成的临时图片。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("2.4 私密票据禁止发送给文字 LLM 或云端多模态服务。私密票据只能使用设备端本地 OCR；您不应将高度敏感信息发送给不受信任的第三方服务。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("2.5 OCR、文字 LLM 和多模态结果都可能出错，尤其是金额、日期、证件号码和有效期。请在保存、报销或用于其他重要用途前逐项核对原图。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("2.6 第三方服务的数据处理：上述文字 LLM 与云端多模态请求均由您的设备直接发送至您配置的服务商，不经过票夹管家的服务器。该服务商如何处理、存储和留存数据由其自身隐私政策决定，我们无法访问、删除或代为撤回；请在启用前确认您信任该服务商。")}</ThemedText>
        </Section>

        <Section title={t("3. 信息存储与保护")} theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>{t("3.1 票据业务数据以当前设备的本地存储为准。本地 OCR 不构成云上传；只有您主动启用的云端识别、文字 LLM 或 WebDAV 备份才会产生对应的数据传输。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("3.2 隐私箱密码只保存在设备安全存储中，应用不保存明文密码。API Key 和 WebDAV 密码也通过设备安全存储保存，不写入普通备份文件。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("3.3 请妥善保管设备、隐私密码和备份文件。清除应用数据、卸载应用或设备损坏可能导致本地票据无法恢复。")}</ThemedText>
        </Section>

        <Section title={t("4. 第三方服务与信息共享")} theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>{t("4.1 您配置的 LLM 或多模态服务商会接收您确认发送的文本或图片。其数据用途、保存期限、训练政策和跨境处理方式由该服务商的隐私政策决定，我们无法替代其作出承诺。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("4.2 WebDAV 备份由您自行配置。备份文件会发送到您填写的服务器；我们不运营该服务器，也不默认接收您的备份数据。服务商能否访问备份取决于您的配置及其政策。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("4.3 意见反馈通过您的系统邮件客户端发送，是否发送由您决定。法律法规要求披露时，我们会在法律允许的范围内处理。")}</ThemedText>
        </Section>

        <Section title={t("5. 您的选择与权利")} theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>{t("5.1 您可随时在设置中关闭云端多模态或文字 LLM，也可在每次图片识别确认弹窗中选择取消。关闭后仍可使用本地 OCR。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("5.2 您可在应用内访问、更正、导出或删除票据，也可在系统设置中撤销相机、相册和位置权限。")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary}>{t("5.3 如需删除已发送到第三方服务商的数据，请联系相应服务商；应用无法替您删除其服务器上的数据。")}</ThemedText>
        </Section>

        <Section title={t("6. 未成年人保护")} theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>{t("若您为未成年人，请在监护人指导下阅读本政策并使用识别、云备份等功能。监护人应特别留意票据和图片中可能包含的个人信息。")}</ThemedText>
        </Section>

        <Section title={t("7. 政策更新")} theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>{t("我们可能因功能或法规变化更新本政策。重大变更会通过应用内页面提示；您可以在设置 > 关于 > 隐私政策中随时查看最新内容。")}</ThemedText>
        </Section>

        <Section title={t("8. 联系我们")} theme={theme} styles={styles}>
          <ThemedText variant="small" color={theme.textSecondary}>{t("如对隐私处理有疑问，可通过“设置 > 帮助与反馈 > 问题反馈”提交邮件反馈。请勿在反馈中附上 API Key、密码或完整敏感票据。")}</ThemedText>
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
