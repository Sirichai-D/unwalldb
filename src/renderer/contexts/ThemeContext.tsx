import React, { createContext, useContext, useEffect, useState, useMemo, useCallback } from 'react';

export type ThemeMode = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

export interface ThemeContextValue {
  theme: ThemeMode;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: ThemeMode) => void;
  toggleTheme: () => void;
}

const THEME_STORAGE_KEY = 'unwalldb_theme_preference';

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export interface ThemeProviderProps {
  children: React.ReactNode;
  defaultTheme?: ThemeMode;
  initialTheme?: ThemeMode;
}

export const ThemeProvider: React.FC<ThemeProviderProps> = ({
  children,
  defaultTheme = 'system',
  initialTheme,
}) => {
  const [theme, setThemeState] = useState<ThemeMode>(() => {
    if (initialTheme) return initialTheme;
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
        if (saved === 'dark' || saved === 'light' || saved === 'system') {
          return saved;
        }
      }
    } catch (_) {}
    return defaultTheme;
  });

  const [systemIsDark, setSystemIsDark] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  });

  // Calculate the effective resolved theme ('dark' or 'light')
  const resolvedTheme: ResolvedTheme = useMemo(() => {
    if (theme === 'system') {
      return systemIsDark ? 'dark' : 'light';
    }
    return theme;
  }, [theme, systemIsDark]);

  // Apply resolved theme attribute to root DOM element
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', resolvedTheme);
    }
  }, [resolvedTheme]);

  // Initial synchronization with Electron API if available and initialTheme not explicitly specified
  useEffect(() => {
    if (initialTheme) return;
    let isMounted = true;

    async function syncInitialTheme() {
      // a theme picked on this page wins: main may not have it yet (saved before main kept the theme)
      let picked: string | null = null;
      try {
        picked = window.localStorage?.getItem(THEME_STORAGE_KEY) ?? null;
      } catch (_) {}
      if (picked === 'dark' || picked === 'light' || picked === 'system') {
        window.unwalldbApi?.theme?.setTheme?.(picked)?.catch((err) => {
          console.warn('[ThemeContext] Failed to set theme via IPC:', err);
        });
        return;
      }
      if (window.unwalldbApi?.theme?.getTheme) {
        try {
          const osTheme = await window.unwalldbApi.theme.getTheme();
          if (isMounted && osTheme) {
            setThemeState(osTheme);
          }
        } catch (err) {
          console.warn('[ThemeContext] Failed to get initial theme from IPC:', err);
        }
      }
    }

    syncInitialTheme();

    return () => {
      isMounted = false;
    };
  }, [initialTheme]);

  // Listen for OS system theme changes (IPC or matchMedia fallback)
  useEffect(() => {
    let unsubscribeIpc: (() => void) | undefined;

    if (window.unwalldbApi?.theme?.onSystemThemeChange) {
      unsubscribeIpc = window.unwalldbApi.theme.onSystemThemeChange((isDark: boolean) => {
        setSystemIsDark(isDark);
      });
    }

    let mediaQuery: MediaQueryList | undefined;
    const handleMediaChange = (e: MediaQueryListEvent) => {
      setSystemIsDark(e.matches);
    };

    if (typeof window !== 'undefined' && window.matchMedia) {
      mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
      if (mediaQuery.addEventListener) {
        mediaQuery.addEventListener('change', handleMediaChange);
      }
    }

    return () => {
      if (unsubscribeIpc) unsubscribeIpc();
      if (mediaQuery && mediaQuery.removeEventListener) {
        mediaQuery.removeEventListener('change', handleMediaChange);
      }
    };
  }, []);

  // Set theme updater with persistence
  const setTheme = useCallback((newTheme: ThemeMode) => {
    setThemeState(newTheme);
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        window.localStorage.setItem(THEME_STORAGE_KEY, newTheme);
      }
    } catch (_) {}

    if (window.unwalldbApi?.theme?.setTheme) {
      window.unwalldbApi.theme.setTheme(newTheme).catch((err) => {
        console.warn('[ThemeContext] Failed to set theme via IPC:', err);
      });
    }
  }, []);

  // Toggle theme between dark and light
  const toggleTheme = useCallback(() => {
    const nextTheme: ThemeMode = resolvedTheme === 'dark' ? 'light' : 'dark';
    setTheme(nextTheme);
  }, [resolvedTheme, setTheme]);

  const value = useMemo<ThemeContextValue>(
    () => ({
      theme,
      resolvedTheme,
      setTheme,
      toggleTheme,
    }),
    [theme, resolvedTheme, setTheme, toggleTheme]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
};

export const useTheme = (): ThemeContextValue => {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within a ThemeProvider');
  }
  return context;
};
