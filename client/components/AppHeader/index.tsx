import { useI18n } from '@/contexts/I18nProvider';
import React, { useState, useMemo, useEffect, useRef } from 'react';
import {
  View,
  TouchableOpacity,
  Modal,
  Pressable,
  Animated,
  Dimensions,
  Image,
  Platform,
  StyleSheet,
} from 'react-native';
import { FontAwesome6 } from '@expo/vector-icons';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { useAuth } from '@/contexts/AuthContext';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { usePathname } from 'expo-router';
import { IconSize, Spacing } from '@/constants/theme';
import { isPresetAvatar, resolvePresetAvatar } from '@/constants/avatars';
import { createStyles } from './styles';
import { FadeSlideIn, PressableScale, useReducedMotion } from '@/components/Motion';

interface AppHeaderProps {
  /**
   * 是否显示返回按钮。不传时非首页就显示，无历史记录时返回首页。
   * 调用方可显式传 false 隐藏。
   */
  showBack?: boolean;
  title?: string;
  rightAction?: React.ReactNode;
  onBackPress?: () => boolean | void;
}

export default function AppHeader({ showBack, title, rightAction, onBackPress }: AppHeaderProps) {
  const { t } = useI18n();
  const MENU_ITEMS = [
    { icon: 'trash', label: t("回收站"), route: '/recycle-bin' },
    { icon: 'folder', label: t("合集管理"), route: '/collections' },
    { icon: 'tags', label: t("标签管理"), route: '/tags' },
    { icon: 'cloud-arrow-up', label: t("数据备份"), route: '/backup' },
    { icon: 'gear', label: t("设置"), route: '/settings' },
    { icon: 'mobile-screen-button', label: t("个人版功能"), route: '/membership' },
    { icon: 'circle-question', label: t("帮助反馈"), route: '/help' },
  ];
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const router = useSafeRouter();
  const pathname = usePathname();
  const { user } = useAuth();
  const [menuVisible, setMenuVisible] = useState(false);
  const menuNavigationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  const slideAnim = useMemo(() => new Animated.Value(Dimensions.get('window').width), []);
  const overlayAnim = useMemo(() => new Animated.Value(0), []);
  const reducedMotion = useReducedMotion();

  // 判断是否在首页
  const isHomePage = pathname === '/';
  // 二级页面默认给出返回入口；显式传入 showBack 时以调用方为准
  const shouldShowBack = showBack ?? !isHomePage;

  useEffect(() => {
    const opening = menuVisible;
    const duration = reducedMotion ? 0 : opening ? 250 : 200;
    Animated.parallel([
      Animated.timing(slideAnim, {
        toValue: opening ? 0 : Dimensions.get('window').width,
        duration,
        useNativeDriver: Platform.OS !== 'web',
      }),
      Animated.timing(overlayAnim, {
        toValue: opening ? 1 : 0,
        duration,
        useNativeDriver: Platform.OS !== 'web',
      }),
    ]).start();
  }, [menuVisible, slideAnim, overlayAnim, reducedMotion]);

  useEffect(() => () => {
    if (menuNavigationTimerRef.current) {
      clearTimeout(menuNavigationTimerRef.current);
      menuNavigationTimerRef.current = null;
    }
  }, []);

  const handleAvatarPress = () => {
    router.push('/profile');
  };

  const handleLogoPress = () => {
    // 如果不在首页，点击logo返回首页
    if (!isHomePage) {
      router.navigate('/');
    }
  };

  const handleMenuPress = (route: string) => {
    setMenuVisible(false);
    if (menuNavigationTimerRef.current) {
      clearTimeout(menuNavigationTimerRef.current);
      menuNavigationTimerRef.current = null;
    }
    if (reducedMotion) {
      router.push(route);
      return;
    }
    menuNavigationTimerRef.current = setTimeout(() => {
      menuNavigationTimerRef.current = null;
      router.push(route);
    }, 200);
  };

  const handleBack = () => {
    if (onBackPress) {
      const shouldBlock = onBackPress();
      if (shouldBlock === true) return;
    }
    // 能返回则返回，否则导航到首页
    if (router.canGoBack()) {
      router.back();
    } else {
      router.navigate('/');
    }
  };

  return (
    <>
      <View style={styles.header}>
        {/* Left Section */}
        <View style={styles.leftSection}>
          {shouldShowBack ? (
            <PressableScale style={styles.iconButton} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }} onPress={handleBack} accessibilityRole="button" accessibilityLabel={t("返回")}>
              <FontAwesome6 name="arrow-left" size={IconSize.lg} color={theme.textPrimary} />
            </PressableScale>
          ) : (
            <PressableScale style={styles.avatarButton} onPress={handleAvatarPress} accessibilityRole="button" accessibilityLabel={t("个人资料")}>
              {isPresetAvatar(user?.avatar) ? (
                <View style={[styles.avatar, { backgroundColor: `${resolvePresetAvatar(user?.avatar).color}25` }]}>
                  <FontAwesome6 name={resolvePresetAvatar(user?.avatar).icon as never} size={16} color={resolvePresetAvatar(user?.avatar).color} />
                </View>
              ) : user?.avatar ? (
                <Image source={{ uri: user.avatar }} style={styles.avatarImage} />
              ) : (
                <View style={styles.avatar}>
                  <FontAwesome6 name="user" size={16} color={theme.textMuted} />
                </View>
              )}
            </PressableScale>
          )}
        </View>

        {/* Center - Logo */}
        <View style={styles.centerSection}>
          <TouchableOpacity 
            style={styles.logo} 
            onPress={handleLogoPress}
            activeOpacity={isHomePage ? 1 : 0.7}
            disabled={isHomePage}
            accessibilityRole="button"
            accessibilityLabel={t("首页")}
          >
            <View style={styles.logoIcon}>
              <FontAwesome6 name="ticket" size={IconSize.sm} color={theme.onAccent} />
            </View>
            <ThemedText variant="title" color={theme.textPrimary} style={styles.logoText} numberOfLines={1}>
              {title || t("票夹管家")}
            </ThemedText>
          </TouchableOpacity>
        </View>

        {/* Right Section */}
        <View style={styles.rightSection}>
          {rightAction}
          {isHomePage && (
            <PressableScale style={styles.iconButton} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }} onPress={() => router.push('/search')} accessibilityRole="button" accessibilityLabel={t("搜索")}>
              <FontAwesome6 name="magnifying-glass" size={IconSize.lg} color={theme.textPrimary} />
            </PressableScale>
          )}
          {!shouldShowBack && (
            <PressableScale style={styles.iconButton} hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }} onPress={() => setMenuVisible(true)} accessibilityRole="button" accessibilityLabel={t("打开菜单")}>
              <FontAwesome6 name="bars" size={IconSize.lg} color={theme.textPrimary} />
            </PressableScale>
          )}
        </View>
      </View>

      {/* Menu Modal - 渐暗遮罩 + 从右侧滑出面板 */}
      <Modal
        visible={menuVisible}
        transparent
        animationType="none"
        statusBarTranslucent={false}
        onRequestClose={() => setMenuVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: theme.overlay, opacity: overlayAnim }]} />
          {/* 左侧点击区域关闭 */}
          <Pressable 
            style={styles.modalDismissArea}
            onPress={() => setMenuVisible(false)}
          />
          
          {/* 右侧菜单面板 */}
          <Animated.View
            style={[
              styles.menuPanel,
              { transform: [{ translateX: slideAnim }] },
            ]}
          >
            {/* 关闭按钮 */}
            <PressableScale
              style={styles.closeButton}
              hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
              onPress={() => setMenuVisible(false)}
              accessibilityRole="button"
              accessibilityLabel={t("关闭菜单")}
            >
              <FontAwesome6 name="xmark" size={IconSize.lg} color={theme.textPrimary} />
            </PressableScale>

            {/* Menu Header */}
            <View style={styles.menuHeader}>
              <View style={styles.menuHeaderIcon}>
                <FontAwesome6 name="ticket" size={IconSize.lg} color={theme.accent} />
              </View>
              <View>
                <ThemedText variant="h4" color={theme.textPrimary}>
                  {t("票夹管家")}</ThemedText>
                <ThemedText variant="small" color={theme.textMuted}>
                  {t("管理您的票据收藏")}</ThemedText>
              </View>
            </View>

            {/* Menu Items */}
            <View style={styles.menuItems}>
              {MENU_ITEMS.map((item, index) => (
                <FadeSlideIn key={item.route} index={index} distance={8}>
                  <PressableScale
                    style={styles.menuItem}
                    onPress={() => handleMenuPress(item.route)}
                    accessibilityRole="button"
                    accessibilityLabel={item.label}
                  >
                    <View style={styles.menuItemIcon}>
                      <FontAwesome6 name={item.icon} size={IconSize.md} color={theme.accent} />
                    </View>
                    <ThemedText variant="body" color={theme.textPrimary} style={styles.menuItemText}>
                      {item.label}
                    </ThemedText>
                    <FontAwesome6 name="chevron-right" size={IconSize.xs} color={theme.textMuted} />
                  </PressableScale>
                </FadeSlideIn>
              ))}
            </View>
          </Animated.View>
        </View>
      </Modal>
    </>
  );
}
