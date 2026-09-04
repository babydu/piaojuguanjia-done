import { StyleSheet } from 'react-native';
import { Spacing } from '@/constants/theme';

export const createStyles = (theme: any) =>
  StyleSheet.create({
    container: {
      flex: 1,
    },
    content: {
      padding: Spacing.lg,
    },
    updateTime: {
      textAlign: 'center',
      marginBottom: Spacing.lg,
    },
    intro: {
      marginBottom: Spacing.xl,
      lineHeight: 24,
    },
    section: {
      marginBottom: Spacing.lg,
    },
    sectionTitle: {
      marginBottom: Spacing.sm,
    },
    footer: {
      height: Spacing["3xl"],
    },
  });
