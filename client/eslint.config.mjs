import { createRequire } from 'node:module';
import path from 'node:path';
import fontawesome6 from '../eslint-plugins/fontawesome6/index.js';
import reanimated from '../eslint-plugins/reanimated/index.js';
import reactnative from '../eslint-plugins/react-native/index.js';

const localRequire = createRequire(import.meta.url);
const globalModuleRoot = process.env.NODE_PATH?.split(path.delimiter).find(Boolean);
const globalRequire = globalModuleRoot
  ? createRequire(path.join(globalModuleRoot, 'package.json'))
  : localRequire;

const requireDependency = (name) => {
  try {
    return localRequire(name);
  } catch {
    return globalRequire(name);
  }
};

const js = requireDependency('@eslint/js');
const globals = requireDependency('globals');
const tseslint = requireDependency('typescript-eslint');
const pluginReact = requireDependency('eslint-plugin-react');
const reactHooks = requireDependency('eslint-plugin-react-hooks');
const regexp = requireDependency('eslint-plugin-regexp');
const pluginImport = requireDependency('eslint-plugin-import');
const a11y = requireDependency('eslint-plugin-react-native-a11y');

export default [
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      'api/**',           // 排除自动生成的 API 代码
      'src/api/**',       // 排除 src 下的自动生成 API
      '.expo/**',         // 排除 Expo 自动生成的文件
      'tailwind.config.js', // 排除 Tailwind 配置文件
      '**/*.d.ts',
      'eslint.config.*',
    ],
  },
  regexp.configs["flat/recommended"],
  js.configs.recommended,
  ...tseslint.configs.recommended,

  // React 的推荐配置
  pluginReact.configs.flat.recommended,
  pluginReact.configs.flat['jsx-runtime'],
  reactHooks.configs.flat.recommended,
  {
    files: ["app/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}", "screens/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}", "components/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}", "contexts/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}", "hooks/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}", "services/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}", "utils/**/*.{js,mjs,cjs,ts,mts,cts,jsx,tsx}"],

    // 语言选项：设置全局变量
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.es2021,
        '__DEV__': 'readonly',
      },
    },

    // React 版本自动检测
    settings: {
      react: {
        version: 'detect',
      },
      'import/resolver': {
        typescript: {
          project: ['./tsconfig.json'],
          alwaysTryTypes: true,
        },
      },
    },

    plugins: {
      import: pluginImport,
      fontawesome6,
      reanimated,
      reactnative,
      'react-native-a11y': a11y,
    },
    rules: {
      // 关闭代码风格规则
      'semi': 'off',
      'quotes': 'off',
      'indent': 'off',
      "no-empty": ["error", { "allowEmptyCatch": true }],
      "no-unused-expressions": "warn",
      "no-useless-escape": "warn",
      'import/no-unresolved': 'error',
      '@typescript-eslint/no-require-imports': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/ban-ts-comment': 'off',
      '@typescript-eslint/no-empty-object-type': 'off',
      'no-prototype-builtins': 'off',
      // Reanimated、PanResponder 和异步仓库初始化依赖可变引用；项目当前未启用 React Compiler。
      'react-hooks/immutability': 'off',
      'react-hooks/preserve-manual-memoization': 'off',
      'react-hooks/refs': 'off',
      'react-hooks/set-state-in-effect': 'off',
      'react/react-in-jsx-scope': 'off',
      'react/jsx-uses-react': 'off',
      'fontawesome6/valid-name': 'error',
      'reanimated/ban-mix-use': 'error',
      // 禁止使用 via.placeholder.com 服务
      'no-restricted-syntax': [
        'error',
        {
          'selector': 'Literal[value=/via\\.placeholder\\.com/]',
          'message': 'via.placeholder.com 服务不可用，禁止在代码中使用',
        },
        {
          'selector': 'TemplateLiteral > TemplateElement[value.raw=/via\\.placeholder\\.com/]',
          'message': 'via.placeholder.com 服务不可用，禁止在代码中使用',
        },
      ],
      'reactnative/wrap-horizontal-scrollview-inside-view': ['error'],
      // 无障碍规则：只保留高信噪比的几条，先以 warning 接入，避免历史代码噪音淹没真实问题。
      // 触摸控件嵌套属于真实交互缺陷，直接按 error 处理。
      // has-valid-accessibility-descriptors / has-accessibility-hint 在项目里误报较多（自定义组件透传），暂不启用。
      'react-native-a11y/no-nested-touchables': 'error',
      'react-native-a11y/has-valid-accessibility-role': 'warn',
      'react-native-a11y/has-valid-accessibility-state': 'warn',
      'react-native-a11y/has-valid-accessibility-value': 'warn',
      'react-native-a11y/has-valid-accessibility-live-region': 'warn',
      'react-native-a11y/has-valid-important-for-accessibility': 'warn',
    },
  },

  {
    files: [
      "metro.config.js",
      "scripts/**/*.{js,cjs}",
      "expo/scripts/**/*.js",
      "eslint.config.js",
      "babel.config.js",
      "server/**/*.js",
      "plugins/**/*.js",
      "react-native.config.js"
    ],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    rules: {
      // 在 .js 文件中关闭 TS 规则
      '@typescript-eslint/no-require-imports': 'off',
      // 在 Node.js 文件中允许 require
      '@typescript-eslint/no-var-requires': 'off',
      'no-undef': 'off',
    },
  },
];
