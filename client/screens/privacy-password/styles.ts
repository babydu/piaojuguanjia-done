import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    scrollView: {
      flex: 1,
    },
    scrollContent: {
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing['2xl'],
      paddingBottom: Spacing['5xl'],
    },
    iconContainer: {
      width: 80,
      height: 80,
      borderRadius: 40,
      justifyContent: 'center',
      alignItems: 'center',
      alignSelf: 'center',
      marginBottom: Spacing.xl,
    },
    desc: {
      textAlign: 'center',
      marginBottom: Spacing.lg,
    },
    warningBox: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: BorderRadius.md,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md,
      marginBottom: Spacing['2xl'],
      gap: Spacing.sm,
    },
    warningText: {
      flex: 1,
      lineHeight: 20,
    },
    form: {
      marginBottom: Spacing['2xl'],
    },
    biometricCard: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: BorderRadius.md,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md,
      marginBottom: Spacing['2xl'],
      gap: Spacing.md,
    },
    biometricInfo: {
      flex: 1,
    },
    biometricDesc: {
      marginTop: Spacing.xs,
    },
    field: {
      marginBottom: Spacing.lg,
    },
    hintCount: {
      textAlign: 'right',
      marginTop: -Spacing.sm,
    },
  });
};
