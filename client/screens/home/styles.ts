import { StyleSheet } from 'react-native';
import { Spacing, BorderRadius, Shadows, Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => {
  return StyleSheet.create({
    container: {
      flex: 1,
      backgroundColor: theme.backgroundRoot,
    },
    scrollContent: {
      paddingBottom: Spacing["5xl"],
    },
    // Search Bar - 可输入的搜索框
    searchBar: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: Spacing.sm,
      paddingHorizontal: Spacing.md,
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.full,
      borderWidth: 1,
      borderColor: theme.border,
      minHeight: 48,
    },
    searchInput: {
      flex: 1,
      paddingVertical: Spacing.sm + 2,
      paddingHorizontal: Spacing.sm,
      fontSize: 15,
      color: theme.textPrimary,
    },
    clearSearchBtn: {
      padding: Spacing.xs,
    },
    searchBtn: {
      backgroundColor: theme.accent,
      paddingVertical: Spacing.xs + 2,
      paddingHorizontal: Spacing.md,
      borderRadius: BorderRadius.full,
      marginLeft: Spacing.sm,
    },
    // New Ticket Button - 简洁的单按钮
    newTicketBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: Spacing.lg,
      minHeight: 48,
      paddingVertical: Spacing.sm + 2,
      paddingHorizontal: Spacing.lg,
      backgroundColor: theme.accent,
      borderRadius: BorderRadius.lg,
      gap: Spacing.sm,
      ...Shadows.sm,
    },
    newTicketIcon: {
      width: 28,
      height: 28,
      borderRadius: 14,
      backgroundColor: `${theme.onAccent}33`,
      justifyContent: 'center',
      alignItems: 'center',
    },
    // Filter Section
    filterSection: {
      marginTop: Spacing.md,
    },
    filterRow: {
      flexDirection: 'row',
      gap: Spacing.sm,
      alignItems: 'flex-start',
    },
    clearBtn: {
      paddingHorizontal: Spacing.sm,
      paddingVertical: Spacing.sm,
      justifyContent: 'center',
      alignItems: 'center',
    },
    // Ticket Section
    ticketSection: {
      marginTop: Spacing.lg,
    },
    sectionHeader: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      alignItems: 'center',
      marginBottom: Spacing.sm,
    },
    ticketList: {
      paddingHorizontal: 0,
    },
    // Ticket Card：靠阴影而非描边表达层级，首页保持通栏无左右边距
    ticketCard: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.lg,
      padding: Spacing.md,
      marginBottom: Spacing.sm,
      gap: Spacing.md,
      ...Shadows.sm,
    },
    ticketCardSelected: {
      backgroundColor: theme.accentSoft,
    },
    thumbnailContainer: {
      position: 'relative',
    },
    thumbnail: {
      width: 56,
      height: 56,
      borderRadius: BorderRadius.md,
      backgroundColor: theme.backgroundTertiary,
    },
    thumbnailPlaceholder: {
      justifyContent: 'center',
      alignItems: 'center',
    },
    imageCount: {
      position: 'absolute',
      bottom: 4,
      right: 4,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(0,0,0,0.6)',
      borderRadius: BorderRadius.full,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    ticketContent: {
      flex: 1,
      justifyContent: 'space-between',
      minHeight: 56,
      gap: Spacing.xs,
    },
    titleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    tagRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    ticketMeta: {
      flexDirection: 'row',
      alignItems: 'center',
    },
    metaItem: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: Spacing.xs,
    },
    // Loading & Empty
    loadingContainer: {
      paddingVertical: Spacing["3xl"],
      alignItems: 'center',
    },
    // Selection Mode Styles
    checkboxContainer: {
      marginRight: Spacing.xs,
    },
    checkbox: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 2,
      borderColor: theme.border,
      justifyContent: 'center',
      alignItems: 'center',
    },
    selectModeBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md,
      paddingTop: Spacing.xl,
      backgroundColor: theme.accent,
    },
    selectModeCancel: {
      padding: Spacing.xs,
    },
    bottomActionBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-around',
      paddingHorizontal: Spacing.lg,
      paddingTop: Spacing.md,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: theme.divider,
      backgroundColor: theme.backgroundDefault,
      ...Shadows.lg,
    },
    actionItem: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    actionIconBg: {
      width: 44,
      height: 44,
      borderRadius: 22,
      justifyContent: 'center',
      alignItems: 'center',
      marginBottom: Spacing.xs,
    },
  });
};
