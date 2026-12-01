import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useEffect } from 'react';
import {
  AccessibilityInfo,
  View,
  TextInput,
  ScrollView,
  LayoutAnimation,
  Platform,
  UIManager,
  StyleSheet,
  FlatList,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { ThemedText } from '@/components/ThemedText';
import { Spacing, BorderRadius, Theme } from '@/constants/theme';
import { MotionModal, PressableScale } from '@/components/Motion';

// 启用 Android 的 LayoutAnimation
if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}

interface DropdownOption {
  id: string | null;
  name: string;
}

interface DropdownPickerProps {
  label: string;
  value: string | null;
  options: DropdownOption[];
  placeholder?: string;
  onChange: (value: string | null) => void;
  allowCreate?: boolean;
  onCreate?: (name: string) => Promise<void>;
  theme: Theme;
}

export function DropdownPicker({
  label,
  value,
  options,
  placeholder = '请选择',
  onChange,
  allowCreate = false,
  onCreate,
  theme,
}: DropdownPickerProps) {
  const { t } = useI18n();
  const displayPlaceholder = t(placeholder);
  const [isOpen, setIsOpen] = useState(false);
  const [searchText, setSearchText] = useState('');
  const [isCreating, setIsCreating] = useState(false);
  const [reduceMotion, setReduceMotion] = useState(false);

  useEffect(() => {
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(enabled => {
      if (mounted) setReduceMotion(enabled);
    }).catch(() => undefined);
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => {
      mounted = false;
      subscription.remove();
    };
  }, []);
  
  const selectedOption = options.find(opt => opt.id === value);
  const filteredOptions = options.filter(opt => 
    opt.name.toLowerCase().includes(searchText.toLowerCase())
  );
  
  const handleSelect = (optionValue: string | null) => {
    if (!reduceMotion) LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
    onChange(optionValue);
    setIsOpen(false);
    setSearchText('');
  };
  
  const handleCreate = async () => {
    if (!searchText.trim() || !onCreate) return;
    
    setIsCreating(true);
    try {
      await onCreate(searchText.trim());
      setSearchText('');
    } finally {
      setIsCreating(false);
    }
  };
  
  const styles = createDropdownStyles(theme);
  
  return (
    <View>
      <PressableScale
        style={styles.trigger}
        onPress={() => setIsOpen(true)}
      >
        <ThemedText 
          variant="body" 
          color={selectedOption ? theme.textPrimary : theme.textMuted}
        >
          {selectedOption?.name || placeholder}
        </ThemedText>
        <FontAwesome6 
          name="chevron-down" 
          size={12} 
          color={theme.textMuted} 
        />
      </PressableScale>
      
      <MotionModal
        visible={isOpen}
        onRequestClose={() => setIsOpen(false)}
        panelStyle={styles.dropdownModal}
      >
            {/* 搜索/创建输入框 */}
            {allowCreate && (
              <View style={styles.searchRow}>
                <TextInput
                  style={styles.searchInput}
                  value={searchText}
                  onChangeText={setSearchText}
                  placeholder={t("输入名称可新建...")}
                  placeholderTextColor={theme.textMuted}
                  autoFocus
                />
                {searchText.trim() && (
                  <PressableScale
                    style={[styles.createBtn, isCreating && styles.createBtnDisabled]}
                    onPress={handleCreate}
                    disabled={isCreating}
                    accessibilityRole="button"
                    accessibilityLabel={t("新建")}
                  >
                    <FontAwesome6 name="plus" size={12} color={theme.buttonPrimaryText} />
                  </PressableScale>
                )}
              </View>
            )}
            
            <FlatList
              data={[{ id: null, name: displayPlaceholder }, ...filteredOptions]}
              keyExtractor={(item, index) => item.id || `placeholder-${index}`}
              renderItem={({ item }) => (
                <PressableScale
                  style={[styles.option, value === item.id && styles.optionSelected]}
                  onPress={() => handleSelect(item.id)}
                  pressedScale={0.985}
                >
                  <ThemedText 
                    variant="body" 
                    color={value === item.id ? theme.primary : theme.textPrimary}
                  >
                    {item.name}
                  </ThemedText>
                  {value === item.id && (
                    <FontAwesome6 name="check" size={12} color={theme.primary} />
                  )}
                </PressableScale>
              )}
              style={styles.optionsList}
            />
            
            {filteredOptions.length === 0 && searchText && !allowCreate && (
              <View style={styles.emptyHint}>
                <ThemedText variant="small" color={theme.textMuted}>
                  {t("未找到匹配项")}</ThemedText>
              </View>
            )}
      </MotionModal>
    </View>
  );
}

// 筛选下拉组件 - 使用Modal实现
interface FilterDropdownProps {
  value: string | null;
  options: DropdownOption[];
  placeholder: string;
  onChange: (value: string | null) => void;
  theme: Theme;
  /** 排序一类的单选筛选项没有“全部”语义，可隐藏该选项，避免回传 null。 */
  showAllOption?: boolean;
}

export function FilterDropdown({
  value,
  options,
  placeholder,
  onChange,
  theme,
  showAllOption = true,
}: FilterDropdownProps) {
  const { t } = useI18n();
  const [isOpen, setIsOpen] = useState(false);
  const selectedOption = options.find(opt => opt.id === value);
  
  const styles = createDropdownStyles(theme);
  
  const handleSelect = (optionValue: string | null) => {
    onChange(optionValue);
    setIsOpen(false);
  };
  
  return (
    <View>
      <PressableScale
        style={[styles.filterBtn, value && styles.filterBtnActive]}
        onPress={() => setIsOpen(true)}
      >
        <ThemedText 
          variant="small" 
          color={value ? theme.buttonPrimaryText : theme.textSecondary}
          numberOfLines={1}
        >
          {selectedOption?.name || placeholder}
        </ThemedText>
        <FontAwesome6 
          name="chevron-down" 
          size={10} 
          color={value ? theme.buttonPrimaryText : theme.textSecondary} 
        />
      </PressableScale>
      
      <MotionModal
        visible={isOpen}
        onRequestClose={() => setIsOpen(false)}
        panelStyle={styles.filterModal}
      >
            {/* 标题 */}
            <View style={styles.filterModalHeader}>
              <ThemedText variant="bodyMedium" color={theme.textPrimary}>
                {t("选择")}{placeholder}
              </ThemedText>
              <PressableScale style={styles.modalClose} onPress={() => setIsOpen(false)} accessibilityRole="button" accessibilityLabel={t("关闭")}>
                <FontAwesome6 name="xmark" size={16} color={theme.textMuted} />
              </PressableScale>
            </View>
            
            <FlatList
              data={showAllOption ? [{ id: null, name: t("全部") }, ...options] : options}
              keyExtractor={(item, index) => item.id || `all-${index}`}
              renderItem={({ item }) => (
                <PressableScale
                  style={[
                    styles.filterOption,
                    value === item.id && styles.filterOptionSelected
                  ]}
                  onPress={() => handleSelect(item.id)}
                  pressedScale={0.985}
                  accessibilityRole="button"
                  accessibilityState={{ selected: value === item.id }}
                  accessibilityLabel={item.name}
                >
                  <ThemedText 
                    variant="body" 
                    color={value === item.id ? theme.primary : theme.textPrimary}
                  >
                    {item.name}
                  </ThemedText>
                  {value === item.id && (
                    <FontAwesome6 name="check" size={14} color={theme.primary} />
                  )}
                </PressableScale>
              )}
            />
      </MotionModal>
    </View>
  );
}

function createDropdownStyles(theme: Theme) {
  return StyleSheet.create({
    // DropdownPicker 样式
    trigger: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.lg,
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.md,
      borderWidth: 1,
      borderColor: theme.border,
    },
    
    // Modal 样式
    dropdownModal: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.xl,
      borderWidth: 1,
      borderColor: theme.borderLight,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.15,
      shadowRadius: 12,
      elevation: 8,
      maxHeight: 360,
    },
    searchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: Spacing.md,
      paddingVertical: Spacing.sm,
      borderBottomWidth: 1,
      borderBottomColor: theme.borderLight,
    },
    searchInput: {
      flex: 1,
      height: 36,
      backgroundColor: theme.backgroundTertiary,
      borderRadius: BorderRadius.md,
      paddingHorizontal: Spacing.md,
      fontSize: 14,
      color: theme.textPrimary,
    },
    createBtn: {
      width: 32,
      height: 32,
      borderRadius: 16,
      backgroundColor: theme.primary,
      justifyContent: 'center',
      alignItems: 'center',
      marginLeft: Spacing.sm,
    },
    createBtnDisabled: {
      opacity: 0.5,
    },
    optionsList: {
      maxHeight: 220,
    },
    option: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: theme.borderLight,
    },
    optionSelected: {
      backgroundColor: theme.primary + '08',
    },
    emptyHint: {
      padding: Spacing.lg,
      alignItems: 'center',
    },
    
    // FilterDropdown 样式
    filterBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingHorizontal: Spacing.sm + 4,
      paddingVertical: Spacing.sm,
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.full,
      borderWidth: 1,
      borderColor: theme.border,
      minWidth: 60,
    },
    filterBtnActive: {
      backgroundColor: theme.primary,
      borderColor: theme.primary,
    },
    filterModal: {
      backgroundColor: theme.backgroundDefault,
      borderRadius: BorderRadius.xl,
      borderWidth: 1,
      borderColor: theme.borderLight,
      shadowColor: '#000',
      shadowOffset: { width: 0, height: 4 },
      shadowOpacity: 0.15,
      shadowRadius: 12,
      elevation: 8,
      maxHeight: 350,
    },
    filterModalHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: theme.borderLight,
    },
    filterOption: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: Spacing.lg,
      paddingVertical: Spacing.md,
      borderBottomWidth: 1,
      borderBottomColor: theme.borderLight,
    },
    filterOptionSelected: {
      backgroundColor: theme.primary + '10',
    },
    modalClose: {
      width: 32,
      height: 32,
      borderRadius: BorderRadius.full,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: theme.backgroundTertiary,
    },
  });
}
