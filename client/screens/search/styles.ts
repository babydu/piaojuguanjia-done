import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Shadows, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    scrollContent: {
      paddingBottom: Spacing["5xl"],
    },
    // Search Section
    searchSection: {
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.md,
    },
    searchRow: {
      flexDirection: 'row',
      gap: Spacing.sm,
    },
    searchInputContainer: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.full,
      borderWidth: 1,
      borderColor: theme.border,
      paddingHorizontal: Spacing.md,
      minHeight: 48,
    },
    searchInput: {
      flex: 1,
      marginLeft: Spacing.sm,
      fontSize: 15,
      color: theme.textPrimary,
    },
    searchBtn: {
      backgroundColor: theme.accent,
      paddingHorizontal: Spacing.lg,
      justifyContent: 'center',
      borderRadius: BorderRadius.full,
      minHeight: 48,
    },
    // Filter Section
    filterSection: {
      marginTop: Spacing.lg,
      paddingHorizontal: Spacing.lg,
    },
    filterRow: {
      flexDirection: 'row',
      gap: Spacing.sm,
    },
    filterBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
      minHeight: 36,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.full,
      borderWidth: 1,
      borderColor: theme.border,
    },
    filterBtnActive: {
      backgroundColor: theme.accentSoft,
      borderColor: theme.accent,
    },
    clearBtn: {
      paddingHorizontal: Spacing.sm,
      justifyContent: 'center',
    },
    // Results Section
    resultsSection: {
      marginTop: Spacing.xl,
    },
    resultsHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingHorizontal: Spacing.lg,
      marginBottom: Spacing.md,
    },
    resultList: {
      paddingHorizontal: Spacing.lg,
    },
    // Result Card
    resultCard: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: Spacing.sm,
      gap: Spacing.md,
    },
    resultThumbnail: {
      width: 56,
      height: 56,
      borderRadius: BorderRadius.md,
      backgroundColor: theme.backgroundTertiary,
    },
    resultContent: {
      flex: 1,
      gap: Spacing.xs,
    },
    resultMeta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    // Modal
    pickerModal: {
      borderRadius: BorderRadius.xl,
      padding: Spacing.lg,
      width: '86%',
      maxWidth: 400,
      ...Shadows.lg,
    },
    pickerTitle: {
      marginBottom: Spacing.md,
      paddingBottom: Spacing.sm,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    pickerItem: {
      paddingVertical: Spacing.md,
      paddingHorizontal: Spacing.sm,
      borderRadius: BorderRadius.md,
    },
    pickerItemActive: {
      backgroundColor: theme.accentSoft,
    },
  });
};
