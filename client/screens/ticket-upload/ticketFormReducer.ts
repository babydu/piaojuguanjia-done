import {
  CREDIT_CURRENCY,
  normalizeAmountInput,
  normalizeMoneyInput,
  validateCustomFieldValues,
  type TicketCurrency,
  type TicketCustomFieldValues,
  type TicketFieldDefinition,
  type TicketMoney,
} from '@/services/ticket-fields/ticketFields';

export interface TicketFormState {
  title: string;
  summary: string;
  ticketDate: Date | null;
  expiryDate: Date | null;
  location: string;
  notes: string;
  ocrText: string | null;
  tagNames: string[];
  tagInput: string;
  collectionId: string | null;
  isPrivate: boolean;
  amount: string;
  currency: TicketCurrency;
  customValues: TicketCustomFieldValues;
}

export type TicketFormPatch = Partial<TicketFormState>;
export type TicketFormUpdate = TicketFormPatch | ((state: TicketFormState) => TicketFormPatch);

export type TicketFormAction =
  | { type: 'update'; patch: TicketFormUpdate }
  | { type: 'fillEmpty'; patch: TicketFormPatch }
  | { type: 'prefillOcrAmount'; value: unknown }
  | { type: 'reset'; values?: TicketFormPatch };

export function createInitialTicketFormState(values: TicketFormPatch = {}): TicketFormState {
  return {
    title: '',
    summary: '',
    ticketDate: null,
    expiryDate: null,
    location: '',
    notes: '',
    ocrText: null,
    tagNames: [],
    tagInput: '',
    collectionId: null,
    isPrivate: false,
    amount: '',
    currency: CREDIT_CURRENCY,
    customValues: {},
    ...values,
  };
}

function isEmptyFormValue(value: TicketFormState[keyof TicketFormState]): boolean {
  return value === null
    || value === undefined
    || value === ''
    || (Array.isArray(value) && value.length === 0);
}

/**
 * 从 OCR 的金额片段中提取第一个非负数值。币种仍使用用户当前选择，
 * 避免识别结果中的符号或默认币种覆盖用户的显式选择。
 */
export function extractOcrAmount(value: unknown, currency: TicketCurrency): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const raw = String(value).trim();
  if (!raw || /[-−]/.test(raw)) return null;
  const match = raw.match(/\d[\d,]*(\.\d*)?|\.\d+/);
  if (!match) return null;
  try {
    return normalizeAmountInput(match[0].replace(/,/g, ''), currency) ?? null;
  } catch {
    return null;
  }
}

export function ticketFormReducer(state: TicketFormState, action: TicketFormAction): TicketFormState {
  switch (action.type) {
    case 'update': {
      const patch = typeof action.patch === 'function' ? action.patch(state) : action.patch;
      return { ...state, ...patch };
    }
    case 'fillEmpty': {
      let next = state;
      for (const key of Object.keys(action.patch) as Array<keyof TicketFormState>) {
        if (!isEmptyFormValue(next[key])) continue;
        const value = action.patch[key];
        if (value === undefined) continue;
        next = { ...next, [key]: value };
      }
      return next;
    }
    case 'prefillOcrAmount': {
      // 必须在实际处理 OCR 结果时基于最新 state 判断，不能使用识别开始时的闭包值。
      if (state.amount.trim()) return state;
      const amount = extractOcrAmount(action.value, state.currency);
      return amount ? { ...state, amount } : state;
    }
    case 'reset':
      return createInitialTicketFormState(action.values);
    default:
      return state;
  }
}

export interface ValidatedTicketStructuredFields {
  money: TicketMoney;
  customFields: TicketCustomFieldValues;
}

/** 新建/编辑提交前的统一边界校验；抛错时由页面提示并中止保存。 */
export function validateStructuredTicketFields(
  form: Pick<TicketFormState, 'amount' | 'currency' | 'customValues'>,
  definitions: readonly TicketFieldDefinition[],
): ValidatedTicketStructuredFields {
  return {
    money: normalizeMoneyInput(form.amount, form.currency),
    customFields: validateCustomFieldValues(form.customValues, definitions),
  };
}
