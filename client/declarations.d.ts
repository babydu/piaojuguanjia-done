// declarations.d.ts

declare module 'expo-file-system/legacy' {
  export * from 'expo-file-system';

  // Expo SDK 54 的 legacy 入口在运行时提供这些常量，但包的类型入口未声明。
  export const documentDirectory: string | null;
  export const cacheDirectory: string | null;
  export enum EncodingType {
    UTF8 = 'utf8',
    Base64 = 'base64',
  }
}
