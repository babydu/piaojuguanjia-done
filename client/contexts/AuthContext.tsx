import React, { createContext, useContext, useState, useEffect, ReactNode } from "react";
import { unifiedStorageService } from "@/services/local-storage";

export interface User {
  id: string;
  phone: string;
  avatar?: string;
  nickname?: string;
  memberLevel: "free" | "pro" | "trial";
  memberExpiredAt?: string;
  storageUsed: number;
  storageLimit: number;
  ticketCount?: number;
  ticketLimit?: number;
  trialUsed?: boolean;
  biometricEnabled?: boolean;
  preferences: {
    cloudBackup?: boolean;
    allowPrivateCloudStorage?: boolean;
    theme?: string;
  };
}

// 保留 guest 目录作为本机稳定的数据命名空间，避免升级后隐藏已有数据。
const LOCAL_DEVICE_USER: User = {
  id: "guest",
  phone: "",
  memberLevel: "free",
  storageUsed: 0,
  storageLimit: 1073741824, // 1GB 本地存储限制
  preferences: {
    cloudBackup: false,
    allowPrivateCloudStorage: false,
  },
};

interface AuthContextType {
  user: User | null;
  token: string | null;
  isAuthenticated: boolean;
  isGuest: boolean;
  isLoading: boolean;
  login: (phone: string, code: string) => Promise<{ success: boolean; error?: string }>;
  oneClickLogin: (token: string, operator: string) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  skipLogin: () => Promise<void>;
  updateUser: (userData: Partial<User>) => void;
  sendVerificationCode: (phone: string) => Promise<{ success: boolean; error?: string; code?: string; _devCode?: string }>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [isGuest, setIsGuest] = useState(false);
  const [isLoading, setIsLoading] = useState(true);

  const clearAuthState = async () => {
    setUser(LOCAL_DEVICE_USER);
    setToken(null);
    setIsGuest(false);
    try {
      await unifiedStorageService.setCurrentUser('guest');
    } catch (storageServiceError) {
      console.error('[AuthContext] 初始化设备存储失败:', storageServiceError);
    }
  };

  const loadStoredUser = async () => {
    try {
      const settings = await unifiedStorageService.getSettings();
      setUser({ ...LOCAL_DEVICE_USER, avatar: settings.avatar });
      setToken(null);
      setIsGuest(false);
      await unifiedStorageService.setCurrentUser('guest');
      setIsLoading(false);
    } catch (error) {
      console.error("[AuthContext] 初始化本地模式失败:", error);
      setUser(LOCAL_DEVICE_USER);
      setIsGuest(false);
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadStoredUser();
  }, []);

  const sendVerificationCode = async (): Promise<{ success: boolean; error?: string; code?: string; _devCode?: string }> =>
    ({ success: false, error: '个人版使用当前设备，无需登录验证码' });

  const login = async (): Promise<{ success: boolean; error?: string }> => {
    await skipLogin();
    return { success: true };
  };

  const oneClickLogin = async (): Promise<{ success: boolean; error?: string }> => {
    await skipLogin();
    return { success: true };
  };

  const skipLogin = async () => {
    try {
      const settings = await unifiedStorageService.getSettings();
      setUser({ ...LOCAL_DEVICE_USER, avatar: settings.avatar });
      setIsGuest(false);
      setToken(null);
      await unifiedStorageService.setCurrentUser('guest');
    } catch (error) {
      console.error("[AuthContext] 设置设备上下文失败:", error);
    }
  };

  const logout = async () => {
    await clearAuthState();
  };

  const updateUser = (userData: Partial<User>) => {
    if (user) {
      const updatedUser = { ...user, ...userData };
      setUser(updatedUser);
    }
  };

  const value: AuthContextType = {
    user,
    token,
    isAuthenticated: !!user,
    isGuest,
    isLoading,
    login,
    oneClickLogin,
    logout,
    skipLogin,
    updateUser,
    sendVerificationCode,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
};
