import React, { useState } from 'react';
import { StyleSheet, TextInput, View, type KeyboardTypeOptions, type StyleProp, type ViewStyle } from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useI18n } from '@/contexts/I18nProvider';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { PressableScale } from '@/components/Motion';
import { BorderRadius, IconSize, Spacing, Typography } from '@/constants/theme';

interface TextFieldProps {
  label?: string;
  value: string;
  onChangeText: (value: string) => void;
  placeholder?: string;
  error?: string | null;
  secureTextEntry?: boolean;
  multiline?: boolean;
  keyboardType?: KeyboardTypeOptions;
  autoCapitalize?: 'none' | 'sentences' | 'words' | 'characters';
  autoFocus?: boolean;
  maxLength?: number;
  editable?: boolean;
  onSubmitEditing?: () => void;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}

/** 统一输入框：标签、错误提示、密码显隐与聚焦态只在这里定义一次。 */
export function TextField({
  label,
  value,
  onChangeText,
  placeholder,
  error,
  secureTextEntry = false,
  multiline = false,
  keyboardType,
  autoCapitalize = 'none',
  autoFocus = false,
  maxLength,
  editable = true,
  onSubmitEditing,
  style,
  testID,
}: TextFieldProps) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const [focused, setFocused] = useState(false);
  const [revealed, setRevealed] = useState(false);

  return (
    <View style={[styles.field, style]}>
      {label ? (
        <ThemedText variant="small" color={theme.textMuted}>
          {label}
        </ThemedText>
      ) : null}
      <View
        style={[
          styles.inputWrapper,
          {
            backgroundColor: theme.backgroundDefault,
            borderColor: error ? theme.error : focused ? theme.accent : theme.borderLight,
          },
          multiline && styles.multilineWrapper,
        ]}
      >
        <TextInput
          testID={testID}
          style={[
            styles.input,
            { color: theme.textPrimary },
            multiline && styles.multilineInput,
          ]}
          value={value}
          onChangeText={onChangeText}
          placeholder={placeholder}
          placeholderTextColor={theme.textMuted}
          secureTextEntry={secureTextEntry && !revealed}
          multiline={multiline}
          keyboardType={keyboardType}
          autoCapitalize={autoCapitalize}
          autoFocus={autoFocus}
          maxLength={maxLength}
          editable={editable}
          autoCorrect={false}
          onSubmitEditing={onSubmitEditing}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          accessibilityLabel={label}
        />
        {secureTextEntry ? (
          <PressableScale
            onPress={() => setRevealed(current => !current)}
            accessibilityRole="button"
            accessibilityLabel={revealed ? t("隐藏密码") : t("显示密码")}
            hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            style={styles.revealButton}
          >
            <FontAwesome6 name={revealed ? 'eye-slash' : 'eye'} size={IconSize.md} color={theme.textMuted} />
          </PressableScale>
        ) : null}
      </View>
      {error ? (
        <ThemedText variant="caption" color={theme.error}>
          {error}
        </ThemedText>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  field: {
    gap: Spacing.xs + 2,
  },
  inputWrapper: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: BorderRadius.lg,
    paddingHorizontal: Spacing.md,
    minHeight: 48,
  },
  multilineWrapper: {
    alignItems: 'flex-start',
    paddingVertical: Spacing.sm,
    minHeight: 96,
  },
  input: {
    flex: 1,
    paddingVertical: Spacing.sm + 2,
    fontSize: Typography.body.fontSize,
  },
  multilineInput: {
    textAlignVertical: 'top',
    minHeight: 80,
  },
  revealButton: {
    paddingLeft: Spacing.sm,
  },
});
