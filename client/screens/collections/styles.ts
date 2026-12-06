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
    collectionItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
      marginBottom: Spacing.sm,
      ...Shadows.sm,
    },
    collectionIcon: {
      width: 40,
      height: 40,
      borderRadius: BorderRadius.md,
      justifyContent: 'center',
      alignItems: 'center',
    },
    collectionInfo: {
      flex: 1,
      gap: Spacing.xs,
    },
    collectionActions: {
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
    // Modal
    modalPanel: {
      borderRadius: BorderRadius.xl,
      padding: Spacing.xl,
      gap: Spacing.lg,
      ...Shadows.lg,
    },
    modalActions: {
      flexDirection: 'row',
      gap: Spacing.md,
    },
    modalAction: {
      flex: 1,
    },
  });
};
