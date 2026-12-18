import {
  createInitialTicketFormState,
  extractOcrAmount,
  ticketFormReducer,
  validateStructuredTicketFields,
  type TicketFormState,
} from './ticketFormReducer';
import {
  TicketFieldValidationError,
  type TicketFieldDefinition,
} from '@/services/ticket-fields/ticketFields';

const definitions: TicketFieldDefinition[] = [
  {
    id: 'field_text',
    name: '座位',
    type: 'text',
    enabled: true,
    sortOrder: 0,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'field_number',
    name: '人数',
    type: 'number',
    enabled: true,
    sortOrder: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'field_date',
    name: '入场日',
    type: 'date',
    enabled: true,
    sortOrder: 2,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  },
];

function state(patch: Partial<TicketFormState> = {}): TicketFormState {
  return createInitialTicketFormState(patch);
}

describe('ticketFormReducer', () => {
  it('类型化更新基础字段且不修改原状态', () => {
    const initial = state();
    const date = new Date(2026, 11, 17);
    const next = ticketFormReducer(initial, {
      type: 'update',
      patch: {
        title: '展览门票',
        summary: '年度展览',
        ticketDate: date,
        location: '上海',
        tagNames: ['展览', '艺术'],
        collectionId: 'collection-1',
        isPrivate: true,
        amount: '88.5',
        currency: 'USD',
        customValues: { field_text: 'A区' },
      },
    });

    expect(next).toMatchObject({
      title: '展览门票',
      summary: '年度展览',
      ticketDate: date,
      location: '上海',
      tagNames: ['展览', '艺术'],
      collectionId: 'collection-1',
      isPrivate: true,
      amount: '88.5',
      currency: 'USD',
      customValues: { field_text: 'A区' },
      notes: '',
      ocrText: null,
    });
    expect(initial.title).toBe('');
    expect(initial.ticketDate).toBeNull();
  });

  it('reset 恢复全部基础字段，也可用服务端/票据初始值重建', () => {
    const dirty = state({
      title: '未保存',
      notes: '私密内容',
      amount: '100',
      customValues: { field_text: '历史' },
      isPrivate: true,
    });

    expect(ticketFormReducer(dirty, { type: 'reset' })).toEqual(state());
    expect(ticketFormReducer(dirty, {
      type: 'reset',
      values: { title: '已加载', amount: '12.30', customValues: { field_text: '保留' } },
    })).toEqual(state({ title: '已加载', amount: '12.30', customValues: { field_text: '保留' } }));
  });

  it('fillEmpty 只填空值，不覆盖已有标题、日期、合集和金额', () => {
    const initial = state({ title: '用户标题', amount: '12' });
    const next = ticketFormReducer(initial, {
      type: 'fillEmpty',
      patch: {
        title: 'OCR 标题',
        summary: 'OCR 简介',
        ticketDate: new Date(2026, 11, 17),
        collectionId: 'collection-1',
        amount: '99',
      },
    });

    expect(next.title).toBe('用户标题');
    expect(next.summary).toBe('OCR 简介');
    expect(next.ticketDate).toEqual(new Date(2026, 11, 17));
    expect(next.collectionId).toBe('collection-1');
    expect(next.amount).toBe('12');
  });

  it('OCR 金额仅在当前金额为空时规范化预填', () => {
    const initial = state({ currency: 'CNY' });
    const prefilled = ticketFormReducer(initial, { type: 'prefillOcrAmount', value: '¥1,288.50' });
    expect(prefilled.amount).toBe('1288.50');
    expect(prefilled.currency).toBe('CNY');

    const userEdited = ticketFormReducer(prefilled, { type: 'update', patch: { amount: '66' } });
    expect(ticketFormReducer(userEdited, { type: 'prefillOcrAmount', value: '999' }).amount).toBe('66');

    const whitespaceOnly = ticketFormReducer(state({ amount: '   ' }), {
      type: 'prefillOcrAmount',
      value: '88',
    });
    expect(whitespaceOnly.amount).toBe('88.00');
  });

  it('OCR 无法确认金额或币种精度不合法时保持为空', () => {
    expect(extractOcrAmount('金额待定', 'CNY')).toBeNull();
    expect(extractOcrAmount('-88.00', 'CNY')).toBeNull();
    expect(extractOcrAmount('12.345', 'CNY')).toBeNull();
    expect(ticketFormReducer(state(), { type: 'prefillOcrAmount', value: '未知' }).amount).toBe('');
  });
});

describe('validateStructuredTicketFields', () => {
  it('返回规范化金额、币种和自定义值，0 不会被当成空值', () => {
    const result = validateStructuredTicketFields({
      amount: '0',
      currency: 'CNY',
      customValues: {
        field_text: '  A区  ',
        field_number: '12.5',
        field_date: '2026-12-17',
      },
    }, definitions);

    expect(result).toEqual({
      money: { amount: '0.00', currency: 'CNY' },
      customFields: {
        field_text: 'A区',
        field_number: '12.50',
        field_date: '2026-12-17',
      },
    });
  });

  it('空金额不生成金额或币种，空自定义值被移除', () => {
    expect(validateStructuredTicketFields({
      amount: '   ',
      currency: 'USD',
      customValues: { field_text: '', field_number: '' },
    }, definitions)).toEqual({ money: {}, customFields: {} });
  });

  it('非法金额和非法自定义字段值抛出可展示的校验错误', () => {
    expect(() => validateStructuredTicketFields({
      amount: '-1',
      currency: 'CNY',
      customValues: {},
    }, definitions)).toThrow(TicketFieldValidationError);

    expect(() => validateStructuredTicketFields({
      amount: '12.5',
      currency: 'JPY',
      customValues: {},
    }, definitions)).toThrow('金额格式不正确');

    expect(() => validateStructuredTicketFields({
      amount: '12',
      currency: 'CNY',
      customValues: { field_number: 'not-a-number' },
    }, definitions)).toThrow('数字字段格式不正确');

    expect(() => validateStructuredTicketFields({
      amount: '12',
      currency: 'CNY',
      customValues: { field_date: '2026-02-31' },
    }, definitions)).toThrow('日期字段需为有效日期');
  });
});
