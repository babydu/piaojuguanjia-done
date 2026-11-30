import { useI18n } from '@/contexts/I18nProvider';
import React, { useMemo } from 'react';
import { ScrollView, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import { ThemedText } from '@/components/ThemedText';
import AppHeader from '@/components/AppHeader';
import { Spacing } from '@/constants/theme';
import { createStyles } from './styles';

type FeatureIconName = React.ComponentProps<typeof FontAwesome6>['name'];

export default function MembershipScreen() {
  const { t } = useI18n();
  const LOCAL_FEATURES: Array<{ icon: FeatureIconName; text: string }> = [
    { icon: 'mobile-screen-button', text: t("设备本地票据与图片") },
    { icon: 'lock', text: t("隐私箱保护") },
    { icon: 'file-export', text: t("本地导出与加密备份") },
    { icon: 'hard-drive', text: t("用户自配 WebDAV 备份") },
    { icon: 'wand-magic-sparkles', text: t("用户自配 OCR 与 LLM") },
  ];
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("个人版")} />
      <ScrollView contentContainerStyle={styles.scrollContent}>
        <View style={styles.header}>
          <View style={styles.crownIcon}>
            <FontAwesome6 name="mobile-screen-button" size={28} color={theme.primary} />
          </View>
          <ThemedText variant="h4" color={theme.textPrimary}>{t("个人版本地功能")}</ThemedText>
          <ThemedText variant="small" color={theme.textSecondary} style={{ marginTop: Spacing.xs, textAlign: 'center' }}>
            {t("票据数据由当前设备保存和控制。")}</ThemedText>
          <View style={styles.memberBadge}>
            <ThemedText style={styles.memberBadgeText}>{t("本地优先")}</ThemedText>
          </View>
        </View>

        <ThemedText style={styles.sectionTitle}>{t("可用功能")}</ThemedText>
        <View style={styles.benefitsList}>
          {LOCAL_FEATURES.map((feature, index) => (
            <View
              key={feature.text}
              style={[styles.benefitItem, index === LOCAL_FEATURES.length - 1 && { borderBottomWidth: 0 }]}
            >
              <View style={styles.benefitIcon}>
                <FontAwesome6 name={feature.icon} size={16} color={theme.primary} />
              </View>
              <ThemedText style={styles.benefitText}>{feature.text}</ThemedText>
              <FontAwesome6 name="check" size={16} color={theme.success} style={styles.benefitCheck} />
            </View>
          ))}
        </View>

        <ThemedText style={styles.disclaimer}>
          {t("当前版本不提供会员购买、试用、续费或云端权益查询。外部 OCR、LLM 和 WebDAV 服务由您在设置中单独配置。")}</ThemedText>
      </ScrollView>
    </Screen>
  );
}
