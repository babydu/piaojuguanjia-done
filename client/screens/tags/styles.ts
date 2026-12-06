import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Shadows, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    listContent: {
      flexGrow: 1,
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.lg,
      paddingBottom: Spacing["5xl"],
    },
    mergeHint: {
      backgroundColor: theme.accentSoft,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md,
    },
    mergeStartButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: Spacing.sm,
      marginHorizontal: Spacing.lg,
      marginTop: Spacing.lg,
      paddingVertical: Spacing.md,
      borderRadius: BorderRadius.lg,
      backgroundColor: theme.backgroundDefault,
      ...Shadows.sm,
    },
    tagItem: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: Spacing.md,
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.lg,
      padding: Spacing.lg,
      marginBottom: Spacing.sm,
      ...Shadows.sm,
    },
    tagItemSelected: {
      backgroundColor: theme.accentSoft,
    },
    tagInfo: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    tagDot: {
      width: 10,
      height: 10,
      borderRadius: 5,
    },
    tagName: {
      flexShrink: 1,
    },
    tagCount: {
      marginLeft: Spacing.xs,
    },
    checkbox: {
      width: 22,
      height: 22,
      borderRadius: BorderRadius.full,
      borderWidth: 2,
      borderColor: theme.border,
      justifyContent: 'center',
      alignItems: 'center',
    },
    checkboxSelected: {
      backgroundColor: theme.accent,
      borderColor: theme.accent,
    },
    tagActions: {
      flexDirection: 'row',
      gap: Spacing.xs,
    },
    actionButton: {
      width: 36,
      height: 36,
      borderRadius: BorderRadius.md,
      backgroundColor: theme.backgroundTertiary,
      justifyContent: 'center',
      alignItems: 'center',
    },
    skeletonRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.lg,
      padding: Spacing.lg,
      marginBottom: Spacing.sm,
    },
    // Modal
    modalPanel: {
      borderRadius: BorderRadius.xl,
      padding: Spacing.xl,
      gap: Spacing.lg,
      ...Shadows.lg,
    },
    modalHeader: {
      gap: Spacing.xs,
    },
    modalActions: {
      flexDirection: 'row',
      gap: Spacing.md,
    },
    modalAction: {
      flex: 1,
    },
    mergeList: {
      maxHeight: 300,
    },
    mergeItem: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: Spacing.md,
      paddingVertical: Spacing.md,
      paddingHorizontal: Spacing.lg,
      backgroundColor: theme.backgroundTertiary,
      borderRadius: BorderRadius.md,
      marginBottom: Spacing.sm,
    },
    mergeItemLeft: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
  });
};
