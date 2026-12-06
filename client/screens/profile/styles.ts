import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Shadows, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    scrollContent: {
      paddingBottom: Spacing["5xl"],
    },
    // Header
    header: {
      backgroundColor: theme.accent,
      paddingHorizontal: Spacing["2xl"],
      paddingTop: Spacing.xl,
      paddingBottom: Spacing["4xl"],
    },
    headerContent: {
      alignItems: 'center',
    },
    avatarContainer: {
      position: 'relative',
      marginBottom: Spacing.lg,
    },
    avatar: {
      width: 80,
      height: 80,
      borderRadius: 40,
      backgroundColor: theme.backgroundDefault,
      justifyContent: 'center',
      alignItems: 'center',
    },
    avatarImage: {
      width: 80,
      height: 80,
      borderRadius: 40,
    },
    avatarEditBadge: {
      position: 'absolute',
      bottom: 0,
      right: 0,
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: theme.accent,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 2,
      borderColor: theme.onAccent,
    },
    phoneText: {
      marginBottom: Spacing.sm,
    },
    memberBadge: {
      backgroundColor: 'rgba(255, 255, 255, 0.22)',
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.xs,
      borderRadius: BorderRadius.full,
    },
    // Stats Section
    statsSection: {
      marginTop: Spacing.lg,
      paddingHorizontal: Spacing.lg,
    },
    sectionTitle: {
      marginBottom: Spacing.md,
    },
    statsGrid: {
      flexDirection: 'row',
      gap: Spacing.md,
    },
    statCard: {
      flex: 1,
      alignItems: 'center',
      gap: Spacing.xs,
    },
    statIcon: {
      width: 44,
      height: 44,
      borderRadius: BorderRadius.md,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: Spacing.xs,
    },
    statSkeletonValue: {
      marginVertical: Spacing.xs,
    },
    // Storage Card
    storageCard: {
      marginHorizontal: Spacing.lg,
      marginTop: Spacing.lg,
      ...Shadows.sm,
    },
    storageHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
    },
    storageTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.sm,
    },
    storageIcon: {
      width: 32,
      height: 32,
      borderRadius: BorderRadius.md,
      justifyContent: 'center',
      alignItems: 'center',
    },
    storageTitle: {
      color: theme.textPrimary,
    },
    storageUsage: {
      color: theme.textMuted,
    },
    // Menu Section
    menuSection: {
      marginTop: Spacing.xl,
      paddingHorizontal: Spacing.lg,
    },
    menuTitle: {
      marginBottom: Spacing.md,
    },
    menuCard: {
      ...Shadows.sm,
    },
    menuRow: {
      paddingHorizontal: Spacing.lg,
    },
    // Avatar Modal
    avatarModal: {
      borderRadius: BorderRadius.xl,
      padding: Spacing.xl,
      width: '88%',
      maxWidth: 380,
      ...Shadows.lg,
    },
    avatarModalHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: Spacing.lg,
    },
    avatarModalClose: {
      padding: Spacing.xs,
    },
    presetTitle: {
      marginTop: Spacing.xl,
      marginBottom: Spacing.md,
    },
    presetGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      rowGap: Spacing.md,
    },
    presetItem: {
      width: '30%',
      alignItems: 'center',
      paddingVertical: Spacing.sm,
      borderRadius: BorderRadius.md,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    presetItemSelected: {
      borderColor: theme.accent,
      backgroundColor: theme.accentSoft,
    },
    presetAvatar: {
      width: 56,
      height: 56,
      borderRadius: 28,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: Spacing.xs,
    },
    avatarPrivacyHint: {
      textAlign: 'center',
      marginTop: Spacing.lg,
    },
  });
};
