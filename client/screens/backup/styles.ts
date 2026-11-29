import { StyleSheet, Platform } from 'react-native';
import { Spacing, BorderRadius, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    scrollContent: {
      flexGrow: 1,
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.lg,
      paddingBottom: Spacing["3xl"],
    },
    section: {
      marginBottom: Spacing.xl,
    },
    sectionTitle: {
      marginBottom: Spacing.sm,
      paddingHorizontal: Spacing.xs,
    },
    card: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.lg,
      borderWidth: 1,
      borderColor: theme.borderLight,
      padding: Spacing.lg,
      ...Platform.select({
        ios: { shadowColor: theme.textPrimary, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.05, shadowRadius: 12 },
        android: { elevation: 2 },
      }),
    },
    infoRow: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      paddingVertical: Spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.borderLight,
    },
    infoRowLast: {
      borderBottomWidth: 0,
    },
    actionButton: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.primary,
      paddingVertical: Spacing.md + 2,
      paddingHorizontal: Spacing.lg,
      borderRadius: BorderRadius.lg,
      marginTop: Spacing.md,
      ...Platform.select({
        ios: { shadowColor: theme.primary, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.16, shadowRadius: 8 },
        android: { elevation: 3 },
      }),
    },
    actionButtonDisabled: {
      opacity: 0.6,
    },
    actionButtonText: {
      marginLeft: Spacing.sm,
    },
    secondaryButton: {
      backgroundColor: theme.backgroundTertiary,
      borderWidth: 1,
      borderColor: theme.border,
      ...Platform.select({
        ios: { shadowColor: theme.textMuted, shadowOpacity: 0.08 },
        android: { elevation: 1 },
      }),
    },
    secondaryButtonText: {
      color: theme.textPrimary,
    },
    warningCard: {
      paddingVertical: Spacing.sm,
      backgroundColor: theme.warning + '08',
      borderColor: theme.warning + '22',
    },
    warningItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: Spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.borderLight,
    },
    warningText: {
      marginLeft: Spacing.sm,
      flex: 1,
    },
    passwordInput: {
      color: theme.textPrimary,
      fontSize: 15,
      paddingVertical: Spacing.md,
      paddingHorizontal: Spacing.md,
      backgroundColor: theme.backgroundRoot,
      borderWidth: 1,
      borderColor: theme.border,
      borderRadius: BorderRadius.md,
    },
    scopeList: {
      maxHeight: 300,
      flexShrink: 1,
    },
    modalPanel: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.xl,
      borderWidth: 1,
      borderColor: theme.borderLight,
    },
  });
};
