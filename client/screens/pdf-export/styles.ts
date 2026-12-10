import { StyleSheet } from 'react-native';
import { BorderRadius, Spacing, type Theme } from '@/constants/theme';

export const createStyles = (theme: Theme) => StyleSheet.create({
  content: {
    paddingHorizontal: Spacing.lg,
    paddingTop: Spacing.lg,
    paddingBottom: Spacing["3xl"],
    gap: Spacing.lg,
  },
  feedback: {
    marginHorizontal: Spacing.lg,
    marginBottom: Spacing.sm,
    padding: Spacing.md,
    gap: Spacing.sm,
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
    borderColor: theme.borderLight,
    backgroundColor: theme.backgroundDefault,
  },
  summary: {
    color: theme.textSecondary,
    fontSize: 14,
    lineHeight: 21,
  },
  warning: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
    borderColor: theme.warning + '30',
    backgroundColor: theme.warning + '0A',
  },
  warningText: {
    flex: 1,
    color: theme.textSecondary,
    fontSize: 13,
    lineHeight: 20,
  },
  section: {
    gap: Spacing.sm,
  },
  sectionTitle: {
    color: theme.textPrimary,
    fontSize: 15,
    fontWeight: '600',
  },
  sectionHint: {
    color: theme.textMuted,
    fontSize: 12,
    lineHeight: 18,
  },
  card: {
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
    borderColor: theme.borderLight,
    backgroundColor: theme.backgroundDefault,
    overflow: 'hidden',
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.md,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: theme.borderLight,
  },
  optionRowLast: {
    borderBottomWidth: 0,
  },
  optionText: {
    flex: 1,
    color: theme.textPrimary,
    fontSize: 14,
  },
  optionDescription: {
    color: theme.textMuted,
    fontSize: 12,
    lineHeight: 18,
    marginTop: 2,
  },
  layoutRow: {
    flexDirection: 'row',
    gap: Spacing.sm,
  },
  layoutCard: {
    flex: 1,
    padding: Spacing.md,
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
    backgroundColor: theme.backgroundDefault,
    gap: Spacing.xs,
  },
  layoutSelected: {
    borderColor: theme.accent,
    backgroundColor: theme.accentSoft,
  },
  layoutTitle: {
    color: theme.textPrimary,
    fontSize: 14,
    fontWeight: '600',
  },
  layoutDescription: {
    color: theme.textMuted,
    fontSize: 12,
    lineHeight: 18,
  },
  segment: {
    flexDirection: 'row',
    borderRadius: BorderRadius.lg,
    borderWidth: 1,
    borderColor: theme.border,
    backgroundColor: theme.backgroundTertiary,
    padding: 3,
  },
  segmentItem: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.md,
  },
  segmentSelected: {
    backgroundColor: theme.backgroundDefault,
  },
  segmentText: {
    color: theme.textSecondary,
    fontSize: 13,
  },
  exportButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.sm,
    minHeight: 48,
    borderRadius: BorderRadius.lg,
    backgroundColor: theme.accent,
  },
  exportButtonDisabled: {
    opacity: 0.55,
  },
  exportButtonText: {
    color: theme.onAccent,
    fontSize: 15,
    fontWeight: '600',
  },
  controls: {
    flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.xs,
  },
  control: {
    minHeight: 44, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm,
    borderRadius: BorderRadius.md, borderWidth: 1, borderColor: theme.border,
    backgroundColor: theme.backgroundDefault, justifyContent: 'center', alignItems: 'center',
  },
  groupHeader: { padding: Spacing.md, gap: Spacing.sm },
  imageRow: { flexDirection: 'row', gap: Spacing.sm, padding: Spacing.md, borderTopWidth: 1, borderTopColor: theme.borderLight },
  input: { minHeight: 48, borderWidth: 1, borderColor: theme.border, borderRadius: BorderRadius.md, padding: Spacing.md, color: theme.textPrimary, backgroundColor: theme.backgroundDefault },
  preview: { width: '100%', height: 430, backgroundColor: '#ffffff', borderRadius: BorderRadius.md },
  error: {
    color: theme.error,
    fontSize: 13,
    lineHeight: 20,
  },
});
