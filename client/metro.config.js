const { getDefaultConfig } = require('expo/metro-config');
const fs = require('fs');
const path = require('path');

const config = getDefaultConfig(__dirname);

const linkedNodeModules = path.join(__dirname, 'node_modules');
const resolvedNodeModules = fs.existsSync(linkedNodeModules)
  ? fs.realpathSync(linkedNodeModules)
  : linkedNodeModules;
const projectReactNative = path.dirname(
  require.resolve('react-native/package.json', { paths: [resolvedNodeModules] }),
);

const defaultResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName.endsWith('/expo-router/entry.js')) {
    return context.resolveRequest(context, 'expo-router/entry', platform);
  }

  if (
    context.originModulePath.includes(`${path.sep}rn-mlkit-ocr${path.sep}`) &&
    (moduleName === 'react-native' || moduleName.startsWith('react-native/'))
  ) {
    const relativeModule = moduleName.slice('react-native'.length) || '/index.js';
    return {
      type: 'sourceFile',
      filePath: path.join(projectReactNative, relativeModule),
    };
  }

  return defaultResolveRequest
    ? defaultResolveRequest(context, moduleName, platform)
    : context.resolveRequest(context, moduleName, platform);
};

const globalNodeModules = (process.env.NODE_PATH || resolvedNodeModules)
  .split(path.delimiter)
  .filter(Boolean);

if (globalNodeModules.length > 0) {
  config.watchFolders = [...new Set([
    ...(config.watchFolders || []),
    ...globalNodeModules,
  ])];
  config.resolver.nodeModulesPaths = [...new Set([
    ...(config.resolver.nodeModulesPaths || []),
    ...globalNodeModules,
  ])];
}

// 安全地获取 Expo 的默认排除列表
const existingBlockList = [].concat(config.resolver.blockList || []);

config.resolver.blockList = [
  ...existingBlockList,
  /.*\/\.expo\/.*/, // Expo 的缓存和构建产物目录

  // 1. 原生代码 (Java/C++/Objective-C)
  /.*\/react-native\/ReactAndroid\/.*/,
  /.*\/react-native\/ReactCommon\/.*/,

  // 2. 纯开发和调试工具
  // 这些工具只在开发电脑上运行，不会被打包到应用中
  /.*\/@typescript-eslint\/eslint-plugin\/.*/,

  // 3. 构建时数据
  // 这个数据库只在打包过程中使用，应用运行时不需要
  /.*\/caniuse-lite\/data\/.*/,

  // 4. 通用规则
  /.*\/__tests__\/.*/, // 排除所有测试目录
  /.*\.git\/.*/, // 排除 Git 目录

  // 5. pnpm 临时目录（避免 ENOENT 错误）
  /.*node_modules\/\.pnpm\/.*_tmp_\d.*/,
];

module.exports = config;
