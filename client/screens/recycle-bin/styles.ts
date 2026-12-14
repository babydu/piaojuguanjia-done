import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Shadows, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    scrollContent: {
      flexGrow: 1,
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.md,
      paddingBottom: Spacing.lg,
    },
    skeletonContainer: {
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.md,
    },
    ticketCard: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.lg,
      marginBottom: Spacing.sm,
      overflow: 'hidden',
      ...Shadows.sm,
    },
    ticketContent: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
      padding: Spacing.md,
    },
    thumbnail: {
      width: 60,
      height: 60,
      borderRadius: BorderRadius.md,
      backgroundColor: theme.backgroundTertiary,
      justifyContent: 'center',
      alignItems: 'center',
    },
    ticketInfo: {
      flex: 1,
      gap: Spacing.xs,
    },
    ticketMeta: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    deletedAt: {
      flexShrink: 1,
    },
    actions: {
      flexDirection: 'row',
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
    },
    actionButton: {
      flex: 1,
      flexDirection: 'row',
      justifyContent: 'center',
      alignItems: 'center',
      gap: Spacing.sm,
      minHeight: 44,
      paddingVertical: Spacing.sm,
    },
    actionButtonLeft: {
      borderRightWidth: StyleSheet.hairlineWidth,
      borderRightColor: theme.divider,
    },
    actionText: {},
    tipText: {
      textAlign: 'center',
      paddingHorizontal: Spacing.xl,
      paddingBottom: Spacing.lg,
    },
    unlockPanel: {
      borderRadius: BorderRadius.xl,
      padding: Spacing.xl,
      gap: Spacing.lg,
    },
    unlockActions: {
      flexDirection: 'row',
      gap: Spacing.md,
    },
    unlockButton: {
      flex: 1,
    },
  });
};
