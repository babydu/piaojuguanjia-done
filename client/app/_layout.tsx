import { useI18n } from '@/contexts/I18nProvider';
import { useEffect } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { AppState, LogBox } from 'react-native';
import Toast from 'react-native-toast-message';
import { AuthProvider } from "@/contexts/AuthContext";
import { AppOperationProvider, useAppOperation } from '@/contexts/AppOperationContext';
import { I18nProvider } from '@/contexts/I18nProvider';
import { ColorSchemeProvider } from '@/hooks/useColorScheme';
import { ThemeProvider } from '@/hooks/useTheme';
import { lockPrivacySession } from '@/services/security/PrivacySession';
import { localTicketService } from '@/services/local-storage/LocalTicketService';
import { cleanupOldPdfExports } from '@/services/export/PdfExportService';
import { prefetchUpdateInfo } from '@/services/updateCheck';

// 过滤掉 React Native 内部的文本节点警告
LogBox.ignoreLogs([
  "TurboModuleRegistry.getEnforcing(...): 'RNMapsAirModule' could not be found",
  "Unexpected text node:",  // 忽略 React Native 内部的文本节点警告
]);

// 额外过滤 console.error 中的文本节点警告（LogBox 无法完全过滤）
if (typeof console !== 'undefined' && console.error) {
  const originalConsoleError = console.error;
  console.error = (...args: any[]) => {
    const message = args[0];
    // 过滤掉 "Unexpected text node" 相关的错误
    if (
      typeof message === 'string' &&
      message.includes('Unexpected text node')
    ) {
      return; // 忽略这个错误
    }
    originalConsoleError.apply(console, args);
  };
}

function AppNavigator() {
  const { t } = useI18n();
  const { isOperationActive } = useAppOperation();

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <StatusBar style="auto" />
      <Stack
        screenOptions={{
          animation: 'slide_from_right',
          gestureEnabled: !isOperationActive,
          gestureDirection: 'horizontal',
          headerShown: false,
        }}
      >
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="ticket-upload" options={{ title: t("上传票据") }} />
        <Stack.Screen name="ticket-detail" options={{ title: t("票据详情") }} />
        <Stack.Screen name="ticket-edit" options={{ title: t("编辑票据") }} />
        <Stack.Screen name="tags" options={{ title: t("标签管理") }} />
        <Stack.Screen name="ticket-fields" options={{ title: t("票据字段") }} />
        <Stack.Screen name="collections" options={{ title: t("合集管理") }} />
        <Stack.Screen name="membership" options={{ title: t("个人版功能") }} />
        <Stack.Screen name="settings" options={{ title: t("设置") }} />
        <Stack.Screen name="privacy-box" options={{ title: t("隐私箱") }} />
        <Stack.Screen name="privacy-password" options={{ title: t("隐私密码") }} />
        <Stack.Screen name="recycle-bin" options={{ title: t("回收站") }} />
        <Stack.Screen name="backup" options={{ title: t("数据备份") }} />
        <Stack.Screen name="pdf-export" options={{ title: t("导出 PDF") }} />
        <Stack.Screen name="themes" options={{ title: t("主题换肤") }} />
        <Stack.Screen name="help" options={{ title: t("帮助与反馈") }} />
        <Stack.Screen name="user-agreement" options={{ title: t("用户服务协议") }} />
        <Stack.Screen name="privacy-policy" options={{ title: t("隐私政策") }} />
      </Stack>
      <Toast />
    </GestureHandlerRootView>
  );
}

function LocalizedApp() {
  useEffect(() => {
    // 补偿进程退出时丢失的 PDF 延迟清理定时器；刚分享的文件保留 5 分钟。
    void cleanupOldPdfExports(5 * 60 * 1000);
    // 预热更新清单，失败静默；首屏渲染不等待网络结果。
    prefetchUpdateInfo();
    const subscription = AppState.addEventListener('change', state => {
      if (state !== 'active') {
        lockPrivacySession();
        void localTicketService.flushTicketIndex()
          .catch(error => console.error('[LocalStorage] 后台索引落盘失败:', error));
      }
    });
    return () => subscription.remove();
  }, []);

  return (
    <AuthProvider>
      <ColorSchemeProvider>
        <ThemeProvider>
          <AppOperationProvider>
            <AppNavigator />
          </AppOperationProvider>
        </ThemeProvider>
      </ColorSchemeProvider>
    </AuthProvider>
  );
}

export default function RootLayout() {
  return (
    <I18nProvider>
      <LocalizedApp />
    </I18nProvider>
  );
}
