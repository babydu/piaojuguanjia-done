import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Shadows, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    scrollContent: {
      flexGrow: 1,
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.lg,
      paddingBottom: Spacing["4xl"],
    },

    section: {
      marginBottom: Spacing.xl,
    },
    sectionTitle: {
      marginBottom: Spacing.md,
    },

    // FAQ 列表
    faqList: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.xl,
      overflow: 'hidden',
      ...Shadows.sm,
    },
    faqItem: {
      padding: Spacing.lg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    faqItemExpanded: {
      borderBottomWidth: 0,
    },
    faqHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    faqQuestion: {
      flex: 1,
    },
    faqAnswer: {
      marginTop: Spacing.md,
      paddingLeft: Spacing.xl,
    },

    // 反馈卡片
    feedbackCard: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.xl,
      padding: Spacing.lg,
      gap: Spacing.md,
      ...Shadows.sm,
    },

    // 类型选择器
    typeSelector: {
      flexDirection: 'row',
      gap: Spacing.sm,
    },
    typeButton: {
      flex: 1,
      minHeight: 40,
      paddingVertical: Spacing.sm,
      paddingHorizontal: Spacing.md,
      borderRadius: BorderRadius.md,
      backgroundColor: theme.backgroundTertiary,
      borderWidth: 1,
      borderColor: 'transparent',
      alignItems: 'center',
      justifyContent: 'center',
    },
    typeButtonActive: {
      backgroundColor: theme.accentSoft,
      borderColor: theme.accent,
    },

    // 提示
    tipSection: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: Spacing.sm,
      padding: Spacing.md,
      backgroundColor: theme.backgroundTertiary,
      borderRadius: BorderRadius.md,
    },
    tipBody: {
      flex: 1,
      gap: Spacing.xs,
    },
    tipText: {
      flex: 1,
    },
  });
};
