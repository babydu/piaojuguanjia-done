import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import * as Crypto from 'expo-crypto';
import Toast from 'react-native-toast-message';
import { useI18n } from '@/contexts/I18nProvider';
import { useTheme } from '@/hooks/useTheme';
import { Screen } from '@/components/Screen';
import AppHeader from '@/components/AppHeader';
import { ThemedText } from '@/components/ThemedText';
import { Card, ListRow } from '@/components/ui';
import { BorderRadius, Spacing, type Theme } from '@/constants/theme';
import { unifiedStorageService, type LocalSettings, type TicketFieldDefinition } from '@/services/local-storage';
import {
  MAX_ENABLED_FIELD_DEFINITIONS,
  canEnableField,
  validateFieldDefinitionInput,
  type TicketFieldType,
} from '@/services/ticket-fields/ticketFields';

const FIELD_TYPES: TicketFieldType[] = ['text', 'number', 'date'];

export default function TicketFieldsScreen() {
  const { t } = useI18n();
  const { theme, isDark } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [definitions, setDefinitions] = useState<TicketFieldDefinition[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [editorVisible, setEditorVisible] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [type, setType] = useState<TicketFieldType>('text');

  const load = useCallback(async () => {
    try {
      const settings = await unifiedStorageService.getSettings();
      setDefinitions(settings.ticketFieldDefinitions ?? []);
    } catch {
      Toast.show({ type: 'error', text1: t("加载失败"), text2: t("无法加载票据字段") });
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  useEffect(() => { void load(); }, [load]);

  const saveDefinitions = async (next: TicketFieldDefinition[], successMessage?: string) => {
    setIsSaving(true);
    try {
      const settings: Partial<LocalSettings> = { ticketFieldDefinitions: next };
      const updated = await unifiedStorageService.updateSettings(settings);
      setDefinitions(updated.ticketFieldDefinitions ?? next);
      if (successMessage) Toast.show({ type: 'success', text1: successMessage });
      return true;
    } catch (error) {
      const message = error instanceof Error ? t(error.message) : t("保存失败");
      Toast.show({ type: 'error', text1: t("保存失败"), text2: message });
      return false;
    } finally {
      setIsSaving(false);
    }
  };

  const openCreate = () => {
    setEditingId(null);
    setName('');
    setType('text');
    setEditorVisible(true);
  };

  const openEdit = (field: TicketFieldDefinition) => {
    setEditingId(field.id);
    setName(field.name);
    setType(field.type);
    setEditorVisible(true);
  };

  const submitEditor = async () => {
    try {
      const validated = validateFieldDefinitionInput({ name, type }, definitions, editingId ?? undefined);
      const now = new Date().toISOString();
      let next: TicketFieldDefinition[];
      if (editingId) {
        next = definitions.map(field => field.id === editingId
          ? { ...field, ...validated, updatedAt: now }
          : field);
      } else {
        const sortOrder = definitions.reduce((max, field) => Math.max(max, field.sortOrder), -1) + 1;
        const field: TicketFieldDefinition = {
          id: Crypto.randomUUID(),
          ...validated,
          enabled: true,
          sortOrder,
          createdAt: now,
          updatedAt: now,
        };
        next = [...definitions, field];
      }
      if (await saveDefinitions(next, t("已保存"))) setEditorVisible(false);
    } catch (error) {
      Toast.show({
        type: 'info',
        text1: t("无法保存字段"),
        text2: error instanceof Error ? t(error.message) : undefined,
      });
    }
  };

  const toggleEnabled = async (field: TicketFieldDefinition) => {
    if (!field.enabled && !canEnableField(definitions, field.id)) {
      Toast.show({ type: 'info', text1: t("最多启用 {count} 个字段", { count: MAX_ENABLED_FIELD_DEFINITIONS }) });
      return;
    }
    await saveDefinitions(definitions.map(item => item.id === field.id
      ? { ...item, enabled: !item.enabled, updatedAt: new Date().toISOString() }
      : item));
  };

  const move = async (field: TicketFieldDefinition, direction: -1 | 1) => {
    const sorted = [...definitions].sort((a, b) => a.sortOrder - b.sortOrder);
    const index = sorted.findIndex(item => item.id === field.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= sorted.length) return;
    [sorted[index], sorted[target]] = [sorted[target], sorted[index]];
    const now = new Date().toISOString();
    const next = sorted.map((item, sortOrder) => ({ ...item, sortOrder, updatedAt: now }));
    setDefinitions(next);
    await saveDefinitions(next);
  };

  const confirmDelete = (field: TicketFieldDefinition) => {
    Alert.alert(
      t("删除字段"),
      t("字段将从新建和编辑表单中移除，历史票据中的值仍会保留。确定删除“{name}”吗？", { name: field.name }),
      [
        { text: t("取消"), style: 'cancel' },
        {
          text: t("删除"),
          style: 'destructive',
          onPress: () => {
            const now = new Date().toISOString();
            void saveDefinitions(definitions.map(item => item.id === field.id
              ? { ...item, enabled: false, deletedAt: now, updatedAt: now }
              : item));
          },
        },
      ],
    );
  };

  return (
    <Screen backgroundColor={theme.backgroundRoot} statusBarStyle={isDark ? 'light' : 'dark'}>
      <AppHeader title={t("票据字段")} rightAction={(
        <TouchableOpacity onPress={openCreate} disabled={isSaving} accessibilityLabel={t("新建字段")} testID="create-field-button">
          <FontAwesome6 name="plus" size={18} color={theme.accent} />
        </TouchableOpacity>
      )} />
      {isLoading ? <ActivityIndicator style={styles.loading} color={theme.accent} /> : (
        <ScrollView contentContainerStyle={styles.content}>
          <ThemedText variant="caption" color={theme.textMuted} style={styles.intro}>
            {t("自定义字段用于记录商户、发票号等结构化信息。删除字段不会删除历史票据中的值。")}
          </ThemedText>
          <Card padding={0}>
            {definitions.length === 0 ? (
              <ListRow title={t("还没有自定义字段")} subtitle={t("点击右上角加号创建")} showChevron={false} last />
            ) : definitions.map((field, index) => (
              <View key={field.id} style={styles.fieldRow}>
                <TouchableOpacity style={styles.fieldMain} onPress={() => openEdit(field)}>
                  <ThemedText variant="bodyMedium" color={field.deletedAt ? theme.textMuted : theme.textPrimary}>
                    {field.name}
                  </ThemedText>
                  <ThemedText variant="caption" color={theme.textMuted}>
                    {t(FIELD_TYPE_LABEL[field.type])} · {field.deletedAt ? t("已删除") : field.enabled ? t("已启用") : t("已停用")}
                  </ThemedText>
                </TouchableOpacity>
                <TouchableOpacity onPress={() => void move(field, -1)} disabled={index === 0 || isSaving} style={styles.iconButton} accessibilityLabel={t("上移")}>
                  <FontAwesome6 name="chevron-up" size={13} color={index === 0 ? theme.border : theme.textMuted} />
                </TouchableOpacity>
                <TouchableOpacity onPress={() => void move(field, 1)} disabled={index === definitions.length - 1 || isSaving} style={styles.iconButton} accessibilityLabel={t("下移")}>
                  <FontAwesome6 name="chevron-down" size={13} color={index === definitions.length - 1 ? theme.border : theme.textMuted} />
                </TouchableOpacity>
                {!field.deletedAt ? (
                  <TouchableOpacity onPress={() => void toggleEnabled(field)} disabled={isSaving} style={styles.iconButton} accessibilityLabel={field.enabled ? t("停用") : t("启用")}>
                    <FontAwesome6 name={field.enabled ? 'eye-slash' : 'eye'} size={14} color={theme.textMuted} />
                  </TouchableOpacity>
                ) : null}
                {!field.deletedAt ? (
                  <TouchableOpacity onPress={() => confirmDelete(field)} disabled={isSaving} style={styles.iconButton} accessibilityLabel={t("删除")}>
                    <FontAwesome6 name="trash" size={14} color={theme.error} />
                  </TouchableOpacity>
                ) : null}
              </View>
            ))}
          </Card>
        </ScrollView>
      )}

      <Modal visible={editorVisible} transparent animationType="fade" onRequestClose={() => setEditorVisible(false)}>
        <Pressable style={styles.modalOverlay} onPress={() => setEditorVisible(false)}>
          <Pressable style={[styles.modalCard, { backgroundColor: theme.backgroundDefault }]} onPress={event => event.stopPropagation()}>
            <ThemedText variant="h4" color={theme.textPrimary}>{editingId ? t("编辑字段") : t("新建字段")}</ThemedText>
            <TextInput
              testID="field-name-input"
              style={[styles.input, { color: theme.textPrimary, borderColor: theme.border }]}
              value={name}
              onChangeText={setName}
              placeholder={t("字段名称")}
              placeholderTextColor={theme.textMuted}
              maxLength={30}
              autoFocus
            />
            <View style={styles.typeRow}>
              {FIELD_TYPES.map(item => (
                <TouchableOpacity
                  key={item}
                  style={[styles.typeChip, { borderColor: theme.border }, type === item && { borderColor: theme.accent, backgroundColor: theme.accentSoft }]}
                  onPress={() => setType(item)}
                  disabled={Boolean(editingId)}
                >
                  <ThemedText variant="small" color={type === item ? theme.accent : theme.textMuted}>{t(FIELD_TYPE_LABEL[item])}</ThemedText>
                </TouchableOpacity>
              ))}
            </View>
            {editingId ? <ThemedText variant="caption" color={theme.textMuted}>{t("字段类型创建后不可修改")}</ThemedText> : null}
            <View style={styles.modalActions}>
              <TouchableOpacity onPress={() => setEditorVisible(false)} style={styles.modalButton}>
                <ThemedText variant="body" color={theme.textSecondary}>{t("取消")}</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => void submitEditor()} style={styles.modalButton} disabled={isSaving} testID="save-field-button">
                {isSaving ? <ActivityIndicator size="small" color={theme.accent} /> : <ThemedText variant="bodyMedium" color={theme.accent}>{t("保存")}</ThemedText>}
              </TouchableOpacity>
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </Screen>
  );
}

const FIELD_TYPE_LABEL: Record<TicketFieldType, string> = {
  text: '文本',
  number: '数字',
  date: '日期',
};

const createStyles = (theme: Theme) => StyleSheet.create({
  content: { padding: Spacing.md, paddingBottom: Spacing['5xl'] },
  loading: { marginTop: Spacing['3xl'] },
  intro: { marginBottom: Spacing.md, lineHeight: 19 },
  fieldRow: {
    minHeight: 64,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: Spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.borderLight,
  },
  fieldMain: { flex: 1, gap: 3 },
  iconButton: { width: 32, height: 40, alignItems: 'center', justifyContent: 'center' },
  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: Spacing.lg },
  modalCard: { width: '100%', maxWidth: 420, borderRadius: BorderRadius.lg, padding: Spacing.lg, gap: Spacing.md },
  input: { borderWidth: 1, borderRadius: BorderRadius.md, paddingHorizontal: Spacing.md, minHeight: 44, fontSize: 15 },
  typeRow: { flexDirection: 'row', gap: Spacing.sm },
  typeChip: { flex: 1, alignItems: 'center', paddingVertical: Spacing.sm, borderWidth: 1, borderRadius: BorderRadius.md },
  modalActions: { flexDirection: 'row', justifyContent: 'flex-end', gap: Spacing.lg },
  modalButton: { minWidth: 56, minHeight: 40, justifyContent: 'center', alignItems: 'center' },
});
