import React, { useMemo } from 'react';
import { ActivityIndicator, TextInput, TouchableOpacity, View } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import DateTimePickerModal from 'react-native-modal-datetime-picker';
import { useI18n } from '@/contexts/I18nProvider';
import { ThemedText } from '@/components/ThemedText';
import { TicketStructuredFieldsEditor } from '@/components/ticket-fields/TicketStructuredFieldsEditor';
import type { Theme } from '@/constants/theme';
import type { TicketFieldDefinition } from '@/services/ticket-fields/ticketFields';
import type { TicketFormState, TicketFormUpdate } from './ticketFormReducer';
import { createStyles } from './styles';

interface Props {
  theme: Theme;
  form: TicketFormState;
  definitions: TicketFieldDefinition[];
  isOrganizing: boolean;
  isOcrLoading: boolean;
  isLocating: boolean;
  onUpdateForm: (patch: TicketFormUpdate) => void;
  onOrganize: () => void;
  onLocate: () => void;
  onShowTicketDatePicker: (visible: boolean) => void;
  onShowExpiryDatePicker: (visible: boolean) => void;
}

export function formatFormDate(date: Date | null): string {
  if (!date) return '';
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/** 标题、日期、地点、备注及结构化字段；提交与识别副作用留在页面容器。 */
export function TicketBasicInfoSection({
  theme,
  form,
  definitions,
  isOrganizing,
  isOcrLoading,
  isLocating,
  onUpdateForm,
  onOrganize,
  onLocate,
  onShowTicketDatePicker,
  onShowExpiryDatePicker,
}: Props) {
  const { t } = useI18n();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const {
    title,
    summary,
    ticketDate,
    expiryDate,
    location,
    notes,
    amount,
    currency,
    customValues,
  } = form;

  return (
    <View style={styles.section}>
      <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.sectionTitle}>
        {t("基本信息")}
      </ThemedText>

      <TouchableOpacity
        style={[styles.ocrBtn, (isOrganizing || isOcrLoading) && styles.ocrBtnLoading]}
        onPress={onOrganize}
        disabled={isOrganizing || isOcrLoading}
      >
        {isOrganizing ? <ActivityIndicator size="small" color={theme.onAccent} /> : <FontAwesome6 name="brain" size={16} color={theme.onAccent} />}
        <ThemedText variant="smallMedium" color={theme.onAccent} style={{ marginLeft: 8 }}>
          {isOrganizing ? t("正在生成整理建议...") : t("使用 LLM 整理票据")}
        </ThemedText>
      </TouchableOpacity>
      <ThemedText variant="caption" color={theme.textMuted} style={{ marginTop: 6 }}>
        {t("仅在点击后发送 OCR 文字和表单文字，不发送票据图片。")}
      </ThemedText>

      <View style={styles.field}>
        <ThemedText variant="small" color={theme.textSecondary}>{t("标题 *")}</ThemedText>
        <TextInput
          style={styles.input}
          value={title}
          onChangeText={value => onUpdateForm({ title: value })}
          placeholder={t("给票据起个名字")}
          placeholderTextColor={theme.textMuted}
        />
      </View>

      <View style={styles.field}>
        <ThemedText variant="small" color={theme.textSecondary}>{t("简介")}</ThemedText>
        <TextInput
          style={[styles.input, styles.textArea]}
          value={summary}
          onChangeText={value => onUpdateForm({ summary: value })}
          placeholder={t("票据内容概述（可AI自动生成）")}
          placeholderTextColor={theme.textMuted}
          multiline
          numberOfLines={3}
          textAlignVertical="top"
        />
        <ThemedText variant="caption" color={theme.textMuted} style={{ marginTop: 4 }}>
          {t("简介是对票据内容的整体梳理，方便快速了解票据信息")}
        </ThemedText>
      </View>

      <View style={styles.field}>
        <ThemedText variant="small" color={theme.textSecondary}>{t("票据日期")}</ThemedText>
        <TouchableOpacity style={styles.datePickerButton} onPress={() => onShowTicketDatePicker(true)}>
          <FontAwesome6 name="calendar" size={14} color={theme.textMuted} style={styles.datePickerIcon} />
          <ThemedText variant="body" color={ticketDate ? theme.textPrimary : theme.textMuted}>
            {ticketDate ? formatFormDate(ticketDate) : t("点击选择日期")}
          </ThemedText>
          <FontAwesome6 name="chevron-right" size={12} color={theme.textMuted} />
        </TouchableOpacity>
      </View>

      <View style={styles.field}>
        <ThemedText variant="small" color={theme.textSecondary}>{t("有效期至")}</ThemedText>
        <TouchableOpacity style={styles.datePickerButton} onPress={() => onShowExpiryDatePicker(true)}>
          <FontAwesome6 name="clock" size={14} color={theme.textMuted} style={styles.datePickerIcon} />
          <ThemedText variant="body" color={expiryDate ? theme.textPrimary : theme.textMuted}>
            {expiryDate ? formatFormDate(expiryDate) : t("点击选择有效期（可选）")}
          </ThemedText>
          <FontAwesome6 name="chevron-right" size={12} color={theme.textMuted} />
        </TouchableOpacity>
      </View>

      <View style={styles.field}>
        <ThemedText variant="small" color={theme.textSecondary}>{t("地点")}</ThemedText>
        <View style={styles.locationRow}>
          <TextInput
            style={styles.locationInput}
            value={location}
            onChangeText={value => onUpdateForm({ location: value })}
            placeholder={t("票据上的地点")}
            placeholderTextColor={theme.textMuted}
          />
          <TouchableOpacity style={styles.locateBtn} onPress={onLocate} disabled={isLocating}>
            {isLocating ? (
              <ActivityIndicator size="small" color={theme.accent} />
            ) : (
              <FontAwesome6 name="location-crosshairs" size={16} color={theme.accent} />
            )}
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.field}>
        <ThemedText variant="small" color={theme.textSecondary}>{t("备注")}</ThemedText>
        <TextInput
          style={[styles.input, styles.textArea]}
          value={notes}
          onChangeText={value => onUpdateForm({ notes: value })}
          placeholder={t("添加备注信息...")}
          placeholderTextColor={theme.textMuted}
          multiline
          numberOfLines={3}
          textAlignVertical="top"
        />
      </View>

      <TicketStructuredFieldsEditor
        theme={theme}
        amount={amount}
        currency={currency}
        values={customValues}
        definitions={definitions}
        onAmountChange={value => onUpdateForm({ amount: value })}
        onCurrencyChange={value => onUpdateForm({ currency: value })}
        onValuesChange={values => onUpdateForm({ customValues: values })}
      />
    </View>
  );
}

interface DatePickersProps {
  theme: Theme;
  visible: { ticket: boolean; expiry: boolean };
  onUpdateForm: (patch: TicketFormUpdate) => void;
  onCloseTicket: () => void;
  onCloseExpiry: () => void;
}

/** 由页面根部挂载，保持日期弹层脱离表单滚动区域。 */
export function TicketDatePickers({
  theme,
  visible,
  onUpdateForm,
  onCloseTicket,
  onCloseExpiry,
}: DatePickersProps) {
  return (
    <>
      <DateTimePickerModal
        isVisible={visible.ticket}
        mode="date"
        display="inline"
        onConfirm={date => {
          onUpdateForm({ ticketDate: date });
          onCloseTicket();
        }}
        onCancel={onCloseTicket}
        accentColor={theme.accent}
      />
      <DateTimePickerModal
        isVisible={visible.expiry}
        mode="date"
        display="inline"
        onConfirm={date => {
          onUpdateForm({ expiryDate: date });
          onCloseExpiry();
        }}
        onCancel={onCloseExpiry}
        accentColor={theme.accent}
      />
    </>
  );
}
