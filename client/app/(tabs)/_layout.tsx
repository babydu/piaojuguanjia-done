import { useI18n } from '@/contexts/I18nProvider';
import { Tabs } from 'expo-router';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { IconSize } from '@/constants/theme';
import { createTabBarStyle } from '@/components/tabBarStyle';

export default function TabsLayout() {
  const { t } = useI18n();
  const { theme } = useTheme();

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: theme.accent,
        tabBarInactiveTintColor: theme.textMuted,
        tabBarStyle: createTabBarStyle(theme),
        tabBarLabelStyle: {
          fontSize: 12,
          fontWeight: '600',
        },
        tabBarItemStyle: {
          paddingTop: 6,
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t("首页"),
          tabBarIcon: ({ color }) => <FontAwesome6 name="house" size={IconSize.lg} color={color} />,
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          title: t("搜索"),
          tabBarIcon: ({ color }) => <FontAwesome6 name="magnifying-glass" size={IconSize.lg} color={color} />,
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: t("我的"),
          tabBarIcon: ({ color }) => <FontAwesome6 name="user" size={IconSize.lg} color={color} />,
        }}
      />
    </Tabs>
  );
}
