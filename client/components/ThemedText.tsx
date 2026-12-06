import { useI18n } from '@/contexts/I18nProvider';
import React, { useMemo } from 'react';
import { Text, TextProps, TextStyle } from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { Typography } from '@/constants/theme';

type TypographyVariant = keyof typeof Typography;

interface ThemedTextProps extends TextProps {
  variant?: TypographyVariant;
  color?: string;
}

export function ThemedText({
  variant = 'body',
  color,
  style,
  children,
  ...props
}: ThemedTextProps) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const typographyStyle = Typography[variant];

  // 列表里每行都会渲染文本，样式对象必须复用，否则每次渲染都产生新引用。
  const textStyle = useMemo<TextStyle>(() => ({
    ...typographyStyle,
    color: color ?? theme.textPrimary,
  }), [typographyStyle, color, theme.textPrimary]);

  return (
    <Text style={[textStyle, style]} {...props}>
      {children}
    </Text>
  );
}
