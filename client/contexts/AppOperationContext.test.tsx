import React, { useEffect } from 'react';
import { Text, BackHandler } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AppOperationProvider, useAppOperation } from './AppOperationContext';
import { localTicketService } from '@/services/local-storage/LocalTicketService';

jest.mock('@/services/local-storage/LocalTicketService', () => ({
  localTicketService: { runExclusiveOperation: jest.fn() },
}));
jest.mock('@/hooks/useTheme', () => ({
  useTheme: () => ({ theme: require('@/constants/theme').Colors.light, isDark: false }),
}));

const runExclusiveOperation = localTicketService.runExclusiveOperation as jest.Mock;
type OperationApi = ReturnType<typeof useAppOperation>;

describe('AppOperationProvider', () => {
  it('独占操作显示全屏遮罩、拦截返回键并拒绝第二个操作', async () => {
    let resolveOperation!: () => void;
    runExclusiveOperation.mockImplementation(() => new Promise<void>(resolve => { resolveOperation = resolve; }));
    const removeListener = jest.fn();
    const backHandlerSpy = jest.spyOn(BackHandler, 'addEventListener').mockReturnValue({ remove: removeListener });
    let api!: OperationApi;
    let renderer!: ReactTestRenderer;

    function Probe() {
      const operationApi = useAppOperation();
      useEffect(() => {
        api = operationApi;
      }, [operationApi]);
      return <Text>页面内容</Text>;
    }

    await act(async () => {
      renderer = create(<AppOperationProvider><Probe /></AppOperationProvider>);
    });

    let operation!: Promise<void>;
    await act(async () => {
      operation = api.runExclusive('备份', async () => undefined);
      await Promise.resolve();
    });

    expect(api.isOperationActive).toBe(true);
    expect(api.operationLabel).toBe('备份');
    const overlay = renderer.root.findByProps({ accessibilityLabel: '备份中，其他功能暂不可用' });
    expect(overlay.props.pointerEvents).toBe('auto');
    expect(overlay.props.accessibilityRole).toBe('progressbar');
    expect(overlay.props.accessibilityViewIsModal).toBe(true);
    const hiddenContent = renderer.root.find(node => node.props.accessibilityElementsHidden === true);
    expect(hiddenContent.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(backHandlerSpy).toHaveBeenCalledWith('hardwareBackPress', expect.any(Function));
    await expect(api.runExclusive('恢复', async () => undefined)).rejects.toThrow('当前已有独占操作正在执行');

    await act(async () => {
      resolveOperation();
      await operation;
    });
    expect(api.isOperationActive).toBe(false);
    expect(renderer.root.findAllByProps({ accessibilityLabel: '备份中，其他功能暂不可用' })).toHaveLength(0);
    expect(removeListener).toHaveBeenCalled();

    await act(async () => renderer.unmount());
    backHandlerSpy.mockRestore();
  });
});
