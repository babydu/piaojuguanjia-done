import { useI18n } from '@/contexts/I18nProvider';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { unifiedStorageService } from '@/services/local-storage';

/** 本地个人版只维护设备资料；guest 目录是兼容既有数据的固定命名空间。 */
export interface LocalUser {
  avatar?: string;
}

interface AuthContextType {
  user: LocalUser | null;
  isLoading: boolean;
  updateUser: (userData: Partial<LocalUser>) => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const { t } = useI18n();
  const [user, setUser] = useState<LocalUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    let active = true;

    const loadLocalProfile = async () => {
      try {
        const settings = await unifiedStorageService.getSettings();
        await unifiedStorageService.setCurrentUser('guest');
        if (active) setUser({ avatar: settings.avatar });
      } catch (error) {
        console.error('[AuthContext] 初始化设备资料失败:', error);
        if (active) setUser({});
      } finally {
        if (active) setIsLoading(false);
      }
    };

    void loadLocalProfile();
    return () => { active = false; };
  }, []);

  const updateUser = useCallback((userData: Partial<LocalUser>) => {
    setUser(current => ({ ...current, ...userData }));
  }, []);

  const value = useMemo(() => ({ user, isLoading, updateUser }), [user, isLoading, updateUser]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
