jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
  removeItem: jest.fn(async () => undefined),
  multiGet: jest.fn(async () => []),
  multiSet: jest.fn(async () => undefined),
}));

jest.mock('@/contexts/I18nProvider', () => ({
  I18nProvider: ({ children }) => children,
  useI18n: () => ({
    language: 'zh-CN',
    setLanguage: jest.fn(async () => undefined),
    t: (key, params = {}) => key.replace(/\{(\w+)\}/g, (match, name) =>
      Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match,
    ),
    formatDate: value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? ''),
    formatNumber: value => String(value),
  }),
}));
