import { StyleSheet, Dimensions } from 'react-native';
import { Spacing, BorderRadius, Shadows, Theme } from '@/constants/theme';

const SCREEN_WIDTH = Dimensions.get('window').width;

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.md,
      backgroundColor: theme.backgroundRoot,
      height: 52,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: theme.divider,
    },
    leftSection: {
      width: 56,
      alignItems: 'flex-start',
    },
    centerSection: {
      flex: 1,
      minWidth: 0,
      alignItems: 'center',
    },
    rightSection: {
      minWidth: 56,
      flexShrink: 0,
      alignItems: 'flex-end',
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: Spacing.sm,
    },
    // Avatar
    avatarButton: {
      padding: Spacing.xs,
    },
    avatar: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: theme.backgroundDefault,
      justifyContent: 'center',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: theme.border,
    },
    avatarImage: {
      width: 36,
      height: 36,
      borderRadius: 18,
      resizeMode: 'cover',
    },
    // Back Button
    iconButton: {
      width: 36,
      height: 36,
      justifyContent: 'center',
      alignItems: 'center',
      backgroundColor: theme.backgroundTertiary,
      borderRadius: BorderRadius.full,
    },
    // Logo
    logo: {
      flexDirection: 'row',
      flexShrink: 1,
      alignItems: 'center',
      gap: Spacing.sm,
    },
    logoIcon: {
      width: 24,
      height: 24,
      borderRadius: BorderRadius.sm,
      backgroundColor: theme.accent,
      justifyContent: 'center',
      alignItems: 'center',
    },
    logoText: {
      flexShrink: 1,
    },
    // Menu Button
    
    // Modal
    modalOverlay: {
      flex: 1,
      flexDirection: 'row',
    },
    modalDismissArea: {
      flex: 1,
    },
    menuPanel: {
      width: SCREEN_WIDTH * 0.72,
      maxWidth: 280,
      backgroundColor: theme.backgroundDefault,
      borderLeftWidth: 1,
      borderLeftColor: theme.divider,
      ...Shadows.lg,
    },
    closeButton: {
      position: 'absolute',
      top: Spacing.md,
      right: Spacing.md,
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: theme.backgroundTertiary,
      justifyContent: 'center',
      alignItems: 'center',
      zIndex: 10,
    },
    menuHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.md,
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.xl,
      paddingTop: Spacing["2xl"],
      backgroundColor: theme.accentSoft,
    },
    menuHeaderIcon: {
      width: 44,
      height: 44,
      borderRadius: BorderRadius.lg,
      backgroundColor: theme.backgroundDefault,
      justifyContent: 'center',
      alignItems: 'center',
    },
    menuItems: {
      paddingVertical: Spacing.sm,
    },
    menuItem: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md + 2,
      marginHorizontal: Spacing.md,
      borderRadius: BorderRadius.md,
      gap: Spacing.md,
    },
    menuItemText: {
      flex: 1,
    },
    menuItemIcon: {
      width: 36,
      height: 36,
      borderRadius: BorderRadius.md,
      backgroundColor: theme.accentSoft,
      justifyContent: 'center',
      alignItems: 'center',
    },
  });
};
