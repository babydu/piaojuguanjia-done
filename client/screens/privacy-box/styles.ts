import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    container: {
      flex: 1,
      justifyContent: 'center',
      alignItems: 'center',
      paddingHorizontal: Spacing["2xl"],
    },

    lockIcon: {
      width: 80,
      height: 80,
      borderRadius: 40,
      backgroundColor: theme.accentSoft,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: Spacing.xl,
    },

    title: {
      marginBottom: Spacing.md,
      textAlign: 'center',
    },

    desc: {
      textAlign: 'center',
      marginBottom: Spacing.xl,
    },

    field: {
      alignSelf: 'stretch',
      marginBottom: Spacing.lg,
    },

    hintBox: {
      flexDirection: 'row',
      alignItems: 'center',
      alignSelf: 'stretch',
      backgroundColor: theme.backgroundTertiary,
      borderRadius: BorderRadius.md,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md,
      marginBottom: Spacing.lg,
      gap: Spacing.sm,
    },

    hintText: {
      flex: 1,
    },

    biometricButton: {
      marginTop: Spacing.md,
    },

    // 票据列表
    scrollContent: {
      flexGrow: 1,
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.md,
      paddingBottom: Spacing["3xl"],
    },

    listContent: {
      flexGrow: 1,
      paddingBottom: Spacing.lg,
    },

    ticketCard: {
      marginBottom: Spacing.md,
    },

    ticketContent: {
      flexDirection: 'row',
      alignItems: 'center',
    },

    ticketImage: {
      width: 60,
      height: 60,
      borderRadius: BorderRadius.md,
      marginRight: Spacing.md,
    },

    ticketInfo: {
      flex: 1,
      gap: Spacing.xs,
    },
  });
};
