import { useI18n } from '@/contexts/I18nProvider';
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ActivityIndicator, BackHandler, Pressable, StyleSheet, View } from 'react-native';
import { localTicketService, type LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';
import { useTheme } from '@/hooks/useTheme';
import { ThemedText } from '@/components/ThemedText';
import { BorderRadius, Spacing, Shadows, type Theme } from '@/constants/theme';

type OperationState = {
  id: number;
  label: string;
  onCancel?: () => void;
};

/** 独占操作的可选进度：只用于在遮罩上补充说明，不参与加锁逻辑。 */
export type OperationProgress = {
  stage: string;
  current: number;
  total: number;
};

type AppOperationContextValue = {
  isOperationActive: boolean;
  operationLabel: string | null;
  runExclusive: <T>(label: string, operation: (mutation: LocalTicketMutationContext) => Promise<T>, onCancel?: () => void) => Promise<T>;
  /** 把当前阶段的说明与进度同步到遮罩；传 null 清除。 */
  updateOperationProgress: (progress: OperationProgress | null) => void;
};

const AppOperationContext = createContext<AppOperationContextValue | null>(null);

export function AppOperationProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const { theme } = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [operation, setOperation] = useState<OperationState | null>(null);
  const [progress, setProgress] = useState<OperationProgress | null>(null);
  const operationIdRef = useRef(0);
  const activeRef = useRef(false);

  const updateOperationProgress = useCallback((next: OperationProgress | null) => {
    setProgress(next);
  }, []);

  const runExclusive = useCallback(async <T,>(
    label: string,
    task: (mutation: LocalTicketMutationContext) => Promise<T>,
    onCancel?: () => void,
  ): Promise<T> => {
    if (activeRef.current) {
      throw new Error(t("当前已有独占操作正在执行，请等待完成"));
    }

    activeRef.current = true;
    const id = ++operationIdRef.current;
    setOperation({ id, label, onCancel });
    setProgress(null);
    try {
      return await localTicketService.runExclusiveOperation(label, task);
    } finally {
      activeRef.current = false;
      setProgress(null);
      setOperation(current => (current?.id === id ? null : current));
    }
  }, [t]);

  useEffect(() => {
    if (!operation) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => subscription.remove();
  }, [operation]);

  const value = useMemo<AppOperationContextValue>(() => ({
    isOperationActive: operation !== null,
    operationLabel: operation?.label ?? null,
    runExclusive,
    updateOperationProgress,
  }), [operation, runExclusive, updateOperationProgress]);

  return (
    <AppOperationContext.Provider value={value}>
      <View
        style={styles.content}
        accessibilityElementsHidden={operation !== null}
        importantForAccessibility={operation ? 'no-hide-descendants' : 'auto'}
      >
        {children}
      </View>
      {operation && (
        <View
          pointerEvents="auto"
          accessible={!operation.onCancel}
          accessibilityRole={operation.onCancel ? undefined : 'progressbar'}
          accessibilityViewIsModal
          accessibilityLiveRegion="polite"
          accessibilityLabel={t("{name}中，其他功能暂不可用", { name: operation.label })}
          style={styles.overlay}
        >
          <View accessible={false} style={styles.card}>
            <ActivityIndicator size="large" color={theme.accent} />
            <ThemedText variant="bodyMedium" color={theme.textPrimary} style={styles.title}>
              {operation.label}
            </ThemedText>
            {progress?.stage ? (
              <ThemedText variant="small" color={theme.textSecondary} style={styles.stage}>
                {progress.stage}
              </ThemedText>
            ) : null}
            {progress && progress.total > 0 ? (
              <View style={styles.progressBlock}>
                <View style={[styles.progressTrack, { backgroundColor: theme.backgroundTertiary }]}>
                  <View
                    style={[
                      styles.progressFill,
                      {
                        backgroundColor: theme.accent,
                        width: `${Math.min(100, Math.max(0, Math.round((progress.current / progress.total) * 100)))}%`,
                      },
                    ]}
                  />
                </View>
                <ThemedText variant="caption" color={theme.textMuted}>
                  {Math.min(progress.current, progress.total)}/{progress.total}
                </ThemedText>
              </View>
            ) : null}
            {operation.onCancel && (
              <Pressable accessibilityRole="button" accessibilityLabel={t("取消导出")} style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: Spacing.lg }} onPress={operation.onCancel}>
                <ThemedText color={theme.accent}>{t("取消导出")}</ThemedText>
              </Pressable>
            )}
            <ThemedText variant="small" color={theme.textSecondary} style={styles.description}>
              {t("为防止数据冲突，其他功能暂不可操作")}
            </ThemedText>
          </View>
        </View>
      )}
    </AppOperationContext.Provider>
  );
}

export function useAppOperation(): AppOperationContextValue {
  const context = useContext(AppOperationContext);
  if (!context) {
    throw new Error('useAppOperation 必须在 AppOperationProvider 内使用');
  }
  return context;
}

const createStyles = (theme: Theme) => StyleSheet.create({
  content: {
    flex: 1,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 9999,
    elevation: 9999,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.overlay,
  },
  card: {
    minWidth: 240,
    maxWidth: '82%',
    paddingHorizontal: Spacing["2xl"],
    paddingVertical: Spacing["3xl"],
    borderRadius: BorderRadius.xl,
    alignItems: 'center',
    backgroundColor: theme.surfaceRaised,
    gap: Spacing.md,
    ...Shadows.lg,
  },
  title: {
    textAlign: 'center',
  },
  stage: {
    textAlign: 'center',
  },
  progressBlock: {
    alignSelf: 'stretch',
    alignItems: 'center',
    gap: Spacing.xs,
  },
  progressTrack: {
    alignSelf: 'stretch',
    height: 6,
    borderRadius: BorderRadius.full,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    borderRadius: BorderRadius.full,
  },
  description: {
    textAlign: 'center',
  },
});
