import React, { useMemo, useState } from 'react';
import { View, TextInput, TouchableOpacity, StyleSheet } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import DateTimePickerModal from 'react-native-modal-datetime-picker';
import { useI18n } from '@/contexts/I18nProvider';
import { ThemedText } from '@/components/ThemedText';
import { BorderRadius, Spacing, type Theme } from '@/constants/theme';
import {
  CURRENCY_META,
  TICKET_CURRENCIES,
  getActiveFieldDefinitions,
  type TicketCurrency,
  type TicketCustomFieldValues,
  type TicketFieldDefinition,
} from '@/services/ticket-fields/ticketFields';

interface Props {
  theme: Theme;
  amount: string;
  currency: TicketCurrency;
  values: TicketCustomFieldValues;
  definitions: TicketFieldDefinition[];
  onAmountChange: (value: string) => void;
  onCurrencyChange: (value: TicketCurrency) => void;
  onValuesChange: (values: TicketCustomFieldValues) => void;
  editable?: boolean;
}

function toDate(value?: string): Date {
  if (value && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
  return new Date();
}

function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 金额、币种和自定义字段的共用编辑器；历史字段值只读但不会从提交载荷中删除。 */
export function TicketStructuredFieldsEditor({
  theme,
  amount,
  currency,
  values,
  definitions,
  onAmountChange,
  onCurrencyChange,
  onValuesChange,
  editable = true,
}: Props) {
  const { t } = useI18n();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [datePickerField, setDatePickerField] = useState<string | null>(null);
  const activeFields = getActiveFieldDefinitions(definitions);
  const activeIds = new Set(activeFields.map(field => field.id));
  const historicalEntries = Object.entries(values).filter(([id]) => !activeIds.has(id) && values[id]);
  const datePickerDefinition = activeFields.find(field => field.id === datePickerField);

  const updateValue = (id: string, value: string) => {
    const next = { ...values };
    if (value) next[id] = value;
    else delete next[id];
    onValuesChange(next);
  };

  return (
    <View style={styles.container}>
      <View style={styles.field}>
        <ThemedText variant="small" color={theme.textSecondary}>{t("金额（可选）")}</ThemedText>
        <View style={styles.amountRow}>
          <TextInput
            style={[styles.input, styles.amountInput]}
            value={amount}
            onChangeText={onAmountChange}
            placeholder="0.00"
            placeholderTextColor={theme.textMuted}
            keyboardType="decimal-pad"
            editable={editable}
            testID="ticket-amount-input"
          />
          <View style={styles.currencyBadge}>
            <ThemedText variant="bodyMedium" color={theme.accent}>{CURRENCY_META[currency].symbol}</ThemedText>
          </View>
        </View>
        <View style={styles.currencyRow}>
          {TICKET_CURRENCIES.map(item => (
            <TouchableOpacity
              key={item}
              style={[styles.currencyChip, item === currency && styles.currencyChipActive]}
              onPress={() => onCurrencyChange(item)}
              disabled={!editable}
              accessibilityRole="button"
              accessibilityState={{ selected: item === currency }}
            >
              <ThemedText variant="caption" color={item === currency ? theme.accent : theme.textMuted}>
                {item}
              </ThemedText>
            </TouchableOpacity>
          ))}
        </View>
      </View>

      {activeFields.map(field => (
        <View key={field.id} style={styles.field}>
          <ThemedText variant="small" color={theme.textSecondary}>{field.name}</ThemedText>
          {field.type === 'date' ? (
            <TouchableOpacity
              style={styles.dateButton}
              onPress={() => setDatePickerField(field.id)}
              disabled={!editable}
              testID={`custom-field-${field.id}`}
            >
              <FontAwesome6 name="calendar" size={14} color={theme.textMuted} />
              <ThemedText variant="body" color={values[field.id] ? theme.textPrimary : theme.textMuted} style={styles.dateText}>
                {values[field.id] || t("选择日期")}
              </ThemedText>
              {values[field.id] && editable ? (
                <TouchableOpacity onPress={() => updateValue(field.id, '')} hitSlop={8}>
                  <FontAwesome6 name="xmark" size={12} color={theme.textMuted} />
                </TouchableOpacity>
              ) : null}
            </TouchableOpacity>
          ) : (
            <TextInput
              style={styles.input}
              value={values[field.id] ?? ''}
              onChangeText={text => updateValue(field.id, text)}
              placeholder={field.type === 'number' ? t("输入数字") : t("输入{name}", { name: field.name })}
              placeholderTextColor={theme.textMuted}
              keyboardType={field.type === 'number' ? 'decimal-pad' : 'default'}
              maxLength={field.type === 'text' ? 500 : 32}
              editable={editable}
              testID={`custom-field-${field.id}`}
            />
          )}
        </View>
      ))}

      {historicalEntries.length > 0 && (
        <View style={styles.historicalBox}>
          <ThemedText variant="caption" color={theme.textMuted}>
            {t("以下字段已停用或删除，历史值仍会保留")}
          </ThemedText>
          {historicalEntries.map(([id, value]) => {
            const definition = definitions.find(field => field.id === id);
            return (
              <View key={id} style={styles.historicalRow}>
                <ThemedText variant="small" color={theme.textSecondary}>
                  {definition?.name ?? t("历史字段")}
                </ThemedText>
                <ThemedText variant="body" color={theme.textPrimary} style={styles.historicalValue}>
                  {value}
                </ThemedText>
              </View>
            );
          })}
        </View>
      )}

      <DateTimePickerModal
        isVisible={datePickerField !== null}
        mode="date"
        display="inline"
        date={toDate(datePickerField ? values[datePickerField] : undefined)}
        onConfirm={date => {
          if (datePickerField) updateValue(datePickerField, formatDate(date));
          setDatePickerField(null);
        }}
        onCancel={() => setDatePickerField(null)}
        accentColor={theme.accent}
      />
    </View>
  );
}

const createStyles = (theme: Theme) => StyleSheet.create({
  container: { gap: Spacing.md },
  field: { gap: Spacing.xs },
  amountRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  input: {
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: BorderRadius.md,
    backgroundColor: theme.backgroundDefault,
    color: theme.textPrimary,
    paddingHorizontal: Spacing.md,
    paddingVertical: Spacing.sm,
    fontSize: 15,
    minHeight: 44,
  },
  amountInput: { flex: 1 },
  currencyBadge: {
    width: 42,
    height: 44,
    borderRadius: BorderRadius.md,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.accentSoft,
  },
  currencyRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  currencyChip: {
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRadius: BorderRadius.sm,
    borderWidth: 1,
    borderColor: theme.borderLight,
  },
  currencyChipActive: { borderColor: theme.accent, backgroundColor: theme.accentSoft },
  dateButton: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    borderWidth: 1,
    borderColor: theme.border,
    borderRadius: BorderRadius.md,
    backgroundColor: theme.backgroundDefault,
    paddingHorizontal: Spacing.md,
  },
  dateText: { flex: 1 },
  historicalBox: {
    gap: Spacing.sm,
    padding: Spacing.sm,
    borderRadius: BorderRadius.md,
    backgroundColor: theme.backgroundDefault,
  },
  historicalRow: { gap: 2 },
  historicalValue: { marginLeft: 2 },
});
