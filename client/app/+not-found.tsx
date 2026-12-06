import { useI18n } from '@/contexts/I18nProvider';
import { View, StyleSheet } from 'react-native';
import { useRouter } from 'expo-router';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { Button } from '@/components/ui/Button';
import { Spacing } from '@/constants/theme';

export default function NotFoundScreen() {
  const { t } = useI18n();
  const { theme } = useTheme();
  const router = useRouter();

  return (
    <View style={[styles.container, { backgroundColor: theme.backgroundRoot }]}>
      <ThemedText variant="h4" color={theme.textPrimary}>
        {t("页面不存在")}
      </ThemedText>
      <ThemedText variant="small" color={theme.textMuted} style={styles.description}>
        {t("该页面可能已被移动或删除")}
      </ThemedText>
      <Button label={t("返回首页")} onPress={() => router.replace('/')} style={styles.action} />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    paddingHorizontal: Spacing.xl,
  },
  description: {
    marginTop: Spacing.sm,
    textAlign: 'center',
  },
  action: {
    marginTop: Spacing.xl,
  },
});
