import { useI18n } from '@/contexts/I18nProvider';
import { Tabs } from 'expo-router';
import { FontAwesome6 } from '@expo/vector-icons';
import { useColorScheme } from '@/hooks/useColorScheme';

export default function TabsLayout() {
  const { t } = useI18n();
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: '#4F46E5',
        tabBarInactiveTintColor: isDark ? '#6B7280' : '#9CA3AF',
        tabBarStyle: {
          display: 'none', // 移除底部导航栏
        },
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t("首页"),
          tabBarIcon: ({ color, size }) => <FontAwesome6 name="house" size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="search"
        options={{
          title: t("搜索"),
          tabBarIcon: ({ color, size }) => <FontAwesome6 name="magnifying-glass" size={size} color={color} />,
        }}
      />
      <Tabs.Screen
        name="profile"
        options={{
          title: t("我的"),
          tabBarIcon: ({ color, size }) => <FontAwesome6 name="user" size={size} color={color} />,
        }}
      />
    </Tabs>
  );
}
