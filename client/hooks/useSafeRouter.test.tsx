import React from 'react';
import renderer, { act } from 'react-test-renderer';
import { Base64 } from 'js-base64';
import { useSafeRouter, useSafeSearchParams } from './useSafeRouter';

const mockRouter = {
  push: jest.fn(),
  replace: jest.fn(),
  navigate: jest.fn(),
  setParams: jest.fn(),
  back: jest.fn(),
};
let mockRawParams: Record<string, string | string[]> = {};

jest.mock('expo-router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => mockRawParams,
}));

const ID_A = '11111111-1111-4111-8111-111111111111';
const ID_B = '22222222-2222-4222-8222-222222222222';

type RouterProbe = {
  router: ReturnType<typeof useSafeRouter>;
  params: Record<string, unknown>;
};

function renderProbe(onValue: (value: RouterProbe) => void): renderer.ReactTestRenderer {
  function Probe() {
    onValue({ router: useSafeRouter(), params: useSafeSearchParams() });
    return null;
  }
  let tree!: renderer.ReactTestRenderer;
  act(() => {
    tree = renderer.create(<Probe />);
  });
  return tree;
}

describe('useSafeRouter ticket selection parameters', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockRawParams = {};
  });

  it('将列表分享选择编码为独立 pathname 和 Payload，而不是拼接查询字符串', () => {
    let probe!: RouterProbe;
    const tree = renderProbe(value => { probe = value; });

    act(() => probe.router.push('/pdf-export', { ticketIds: [ID_A, ID_B] }));

    expect(mockRouter.push).toHaveBeenCalledTimes(1);
    const route = mockRouter.push.mock.calls[0][0] as {
      pathname: string;
      params: { __safeRouterPayload__: string; ticketIds: string[] };
    };
    expect(route.pathname).toBe('/pdf-export');
    expect(route.params.ticketIds).toEqual([ID_A, ID_B]);
    expect(JSON.parse(Base64.decode(route.params.__safeRouterPayload__))).toEqual({
      ticketIds: [ID_A, ID_B],
    });
    act(() => tree.unmount());
  });

  it('详情分享传递单张票据 ID，批量备份保留完整数组', () => {
    let probe!: RouterProbe;
    const tree = renderProbe(value => { probe = value; });

    act(() => {
      probe.router.push('/pdf-export', { ticketIds: ID_A });
      probe.router.push('/backup', { ticketIds: [ID_A, ID_B] });
    });

    expect(mockRouter.push.mock.calls.map(call => call[0].pathname)).toEqual(['/pdf-export', '/backup']);
    expect(mockRouter.push.mock.calls.map(call => call[0].params.ticketIds)).toEqual([ID_A, [ID_A, ID_B]]);
    act(() => tree.unmount());
  });

  it('接收端从 Payload 还原数组，并在 Payload 丢失时使用可读 ticketIds 回退', () => {
    let probe!: RouterProbe;
    let tree = renderProbe(value => { probe = value; });

    act(() => probe.router.push('/pdf-export', { ticketIds: [ID_A, ID_B] }));
    const route = mockRouter.push.mock.calls[0][0] as { params: Record<string, string | string[]> };
    act(() => tree.unmount());

    mockRawParams = route.params;
    tree = renderProbe(value => { probe = value; });
    expect(probe.params.ticketIds).toEqual([ID_A, ID_B]);
    act(() => tree.unmount());

    mockRawParams = { ticketIds: [ID_A, ID_B] };
    tree = renderProbe(value => { probe = value; });
    expect(probe.params.ticketIds).toEqual([ID_A, ID_B]);
    act(() => tree.unmount());
  });

  it('兼容深链接中的单个和重复查询参数', () => {
    mockRawParams = { ticketIds: `${ID_A},${ID_B}` };
    let probe!: RouterProbe;
    let tree = renderProbe(value => { probe = value; });
    expect(probe.params.ticketIds).toBe(`${ID_A},${ID_B}`);
    act(() => tree.unmount());

    mockRawParams = { ticketIds: [ID_A, ID_B, ID_A] };
    tree = renderProbe(value => { probe = value; });
    expect(probe.params.ticketIds).toEqual([ID_A, ID_B, ID_A]);
    act(() => tree.unmount());
  });
});
