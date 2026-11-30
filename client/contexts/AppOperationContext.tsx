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
import { ActivityIndicator, BackHandler, StyleSheet, Text, View } from 'react-native';
import { localTicketService, type LocalTicketMutationContext } from '@/services/local-storage/LocalTicketService';

type OperationState = {
  id: number;
  label: string;
};

type AppOperationContextValue = {
  isOperationActive: boolean;
  operationLabel: string | null;
  runExclusive: <T>(label: string, operation: (mutation: LocalTicketMutationContext) => Promise<T>) => Promise<T>;
};

const AppOperationContext = createContext<AppOperationContextValue | null>(null);

export function AppOperationProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const [operation, setOperation] = useState<OperationState | null>(null);
  const operationIdRef = useRef(0);
  const activeRef = useRef(false);

  const runExclusive = useCallback(async <T,>(
    label: string,
    task: (mutation: LocalTicketMutationContext) => Promise<T>,
  ): Promise<T> => {
    if (activeRef.current) {
      throw new Error(t("当前已有独占操作正在执行，请等待完成"));
    }

    activeRef.current = true;
    const id = ++operationIdRef.current;
    setOperation({ id, label });
    try {
      return await localTicketService.runExclusiveOperation(label, task);
    } finally {
      activeRef.current = false;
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
  }), [operation, runExclusive]);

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
          accessible
          accessibilityRole="progressbar"
          accessibilityViewIsModal
          accessibilityLiveRegion="polite"
          accessibilityLabel={t("{name}中，其他功能暂不可用", { name: operation.label })}
          style={styles.overlay}
        >
          <View accessible={false} style={styles.card}>
            <ActivityIndicator size="large" color="#2563eb" />
            <Text style={styles.title}>{operation.label}</Text>
            <Text style={styles.description}>{t("为防止数据冲突，其他功能暂不可操作")}</Text>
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

const styles = StyleSheet.create({
  content: {
    flex: 1,
  },
  overlay: {
    ...StyleSheet.absoluteFillObject,
    zIndex: 9999,
    elevation: 9999,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.58)',
  },
  card: {
    minWidth: 240,
    maxWidth: '82%',
    paddingHorizontal: 24,
    paddingVertical: 28,
    borderRadius: 16,
    alignItems: 'center',
    backgroundColor: '#ffffff',
    gap: 12,
  },
  title: {
    fontSize: 17,
    fontWeight: '600',
    color: '#0f172a',
  },
  description: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    color: '#475569',
  },
});
