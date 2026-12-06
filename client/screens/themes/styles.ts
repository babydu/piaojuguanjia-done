import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Shadows, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    scrollContent: {
      flexGrow: 1,
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.md,
      paddingBottom: Spacing["3xl"],
    },
    section: {
      marginBottom: Spacing.xl,
    },
    sectionTitle: {
      marginBottom: Spacing.md,
    },
    card: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.xl,
      overflow: 'hidden',
      ...Shadows.sm,
    },
    themeItem: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: Spacing.lg,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    themeItemLast: {
      borderBottomWidth: 0,
    },
    themePreview: {
      width: 48,
      height: 48,
      borderRadius: BorderRadius.md,
      marginRight: Spacing.md,
      overflow: 'hidden',
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: theme.border,
    },
    themePreviewGradient: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
    },
    themeInfo: {
      flex: 1,
    },
    themeName: {
      marginBottom: 2,
    },
    themeDesc: {
      marginTop: 2,
    },
    checkIcon: {
      width: 24,
      height: 24,
      borderRadius: 12,
      backgroundColor: theme.accent,
      justifyContent: 'center',
      alignItems: 'center',
    },
    colorSection: {
      marginBottom: Spacing.xl,
    },
    colorGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      padding: Spacing.lg,
      gap: Spacing.md,
    },
    colorItem: {
      width: '30%',
      alignItems: 'center',
    },
    colorPreview: {
      width: 56,
      height: 56,
      borderRadius: BorderRadius.lg,
      marginBottom: Spacing.sm,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 2,
      borderColor: 'transparent',
    },
    colorName: {
      textAlign: 'center',
    },
    tipText: {
      marginTop: Spacing.lg,
    },
  });
};
