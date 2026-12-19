import React, { useMemo } from 'react';
import { View, StyleSheet } from 'react-native';
import { useI18n } from '@/contexts/I18nProvider';
import { ThemedText } from '@/components/ThemedText';
import { Spacing, type Theme } from '@/constants/theme';
import {
  formatTicketAmount,
  getDisplayTicketFields,
  type TicketCustomFieldValues,
  type TicketFieldDefinition,
} from '@/services/ticket-fields/ticketFields';

interface Props {
  theme: Theme;
  amount?: string;
  currency?: string;
  customFields?: TicketCustomFieldValues;
  definitions?: TicketFieldDefinition[];
}

/** 详情与导出预览共用的只读结构化字段。 */
export function TicketStructuredFieldsView({ theme, amount, currency, customFields, definitions = [] }: Props) {
  const { t } = useI18n();
  const styles = useMemo(() => createStyles(), []);
  const money = formatTicketAmount(amount, currency);
  const fields = getDisplayTicketFields(customFields, definitions);
  if (!money && fields.length === 0) return null;

  return (
    <View style={styles.container}>
      {money ? (
        <View style={styles.row}>
          <ThemedText variant="smallMedium" color={theme.textMuted}>{t("金额")}</ThemedText>
          <ThemedText variant="bodyMedium" color={theme.textPrimary}>{money}</ThemedText>
        </View>
      ) : null}
      {fields.map(field => {
        const name = field.name === '历史字段' ? t('历史字段') : field.name;
        return (
          <View key={field.id} style={styles.row}>
            <ThemedText variant="small" color={theme.textMuted}>
              {field.historical ? `${name} · ${t("历史")}` : name}
            </ThemedText>
            <ThemedText variant="body" color={theme.textSecondary} style={styles.value} selectable>
              {field.value}
            </ThemedText>
          </View>
        );
      })}
    </View>
  );
}

const createStyles = () => StyleSheet.create({
  container: { gap: Spacing.sm, marginVertical: Spacing.md },
  row: { gap: 2 },
  value: { flexShrink: 1 },
});
