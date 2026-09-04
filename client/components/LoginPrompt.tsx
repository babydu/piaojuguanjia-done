import React from 'react';
import {
  View,
  Modal,
  TouchableOpacity,
  TouchableWithoutFeedback,
} from 'react-native';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { useAuth } from '@/contexts/AuthContext';
import { useSafeRouter } from '@/hooks/useSafeRouter';
import { createStyles } from './styles';

interface LoginPromptProps {
  visible: boolean;
  onClose: () => void;
  onContinue?: () => void;
  title?: string;
  message?: string;
}

export const LoginPrompt: React.FC<LoginPromptProps> = ({
  visible,
  onClose,
  onContinue,
  title = '建议登录',
  message = '登录后可将票据保存到云端，避免数据丢失。游客模式下数据仅保存在本地设备。',
}) => {
  const { theme } = useTheme();
  const styles = createStyles(theme);
  const { isGuest } = useAuth();
  const router = useSafeRouter();

  const handleLogin = () => {
    onClose();
    router.push('/login');
  };

  const handleContinue = () => {
    onClose();
    onContinue?.();
  };

  if (!isGuest) {
    // 已登录用户不显示提示
    return null;
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onClose}
    >
      <TouchableWithoutFeedback onPress={onClose}>
        <View style={styles.overlay}>
          <TouchableWithoutFeedback>
            <View style={styles.modalContent}>
              <ThemedText variant="h4" color={theme.textPrimary} style={styles.modalTitle}>
                {title}
              </ThemedText>
              
              <ThemedText variant="body" color={theme.textSecondary} style={styles.modalMessage}>
                {message}
              </ThemedText>

              <View style={styles.modalButtons}>
                <TouchableOpacity
                  style={[styles.modalButton, styles.secondaryButton]}
                  onPress={handleContinue}
                >
                  <ThemedText variant="bodyMedium" color={theme.textSecondary}>
                    继续使用
                  </ThemedText>
                </TouchableOpacity>
                
                <TouchableOpacity
                  style={[styles.modalButton, styles.primaryButton]}
                  onPress={handleLogin}
                >
                  <ThemedText variant="bodyMedium" color={theme.buttonPrimaryText}>
                    去登录
                  </ThemedText>
                </TouchableOpacity>
              </View>
            </View>
          </TouchableWithoutFeedback>
        </View>
      </TouchableWithoutFeedback>
    </Modal>
  );
};

// Hook: 用于检测游客模式并显示提示
export const useLoginPrompt = () => {
  const { isGuest } = useAuth();
  const [showPrompt, setShowPrompt] = React.useState(false);

  // 检查是否需要提示登录
  const checkAndPrompt = React.useCallback((): boolean => {
    if (isGuest) {
      setShowPrompt(true);
      return true; // 是游客，显示了提示
    }
    return false; // 已登录，不需要提示
  }, [isGuest]);

  const hidePrompt = React.useCallback(() => {
    setShowPrompt(false);
  }, []);

  return {
    showPrompt,
    checkAndPrompt,
    hidePrompt,
    isGuest,
  };
};
