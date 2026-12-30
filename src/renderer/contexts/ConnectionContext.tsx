import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  type ReactNode,
} from 'react';
import type {
  ConnectionProfile,
  ConnectionTestResult,
  ConnectionStatusEvent,
  ConnectionStatus,
  ServerInfo,
} from '@shared/types/connection';

export interface ActiveSessionInfo {
  sessionId: string;
  profileId: string;
  serverInfo: ServerInfo;
  status: ConnectionStatus;
  statusMessage?: string;
}

export interface ConnectionContextValue {
  profiles: ConnectionProfile[];
  activeSessions: Map<string, ActiveSessionInfo>;
  currentSessionId: string | null;
  isLoading: boolean;
  setCurrentSessionId: (id: string | null) => void;
  loadProfiles: () => Promise<void>;
  saveProfile: (profile: ConnectionProfile, password?: string) => Promise<string>;
  deleteProfile: (id: string) => Promise<void>;
  testConnection: (profile: ConnectionProfile, password?: string) => Promise<ConnectionTestResult>;
  connect: (profileId: string, password?: string) => Promise<{ sessionId: string; serverInfo: ServerInfo }>;
  disconnect: (sessionId: string) => Promise<void>;
  listDatabases: (sessionId: string) => Promise<string[]>;
}

const ConnectionContext = createContext<ConnectionContextValue | undefined>(undefined);

export interface ConnectionProviderProps {
  children: ReactNode;
  initialProfiles?: ConnectionProfile[];
}

export const ConnectionProvider: React.FC<ConnectionProviderProps> = ({
  children,
  initialProfiles = [],
}) => {
  const [profiles, setProfiles] = useState<ConnectionProfile[]>(initialProfiles);
  const [activeSessions, setActiveSessions] = useState<Map<string, ActiveSessionInfo>>(new Map());
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);

  const loadProfiles = useCallback(async () => {
    if (!window.unwalldbApi?.connection) return;
    setIsLoading(true);
    try {
      const list = await window.unwalldbApi.connection.listProfiles();
      setProfiles(list);
    } catch (err) {
      console.error('[ConnectionContext] Failed to load profiles:', err);
    } finally {
      setIsLoading(false);
    }
  }, []);

  const saveProfile = useCallback(
    async (profile: ConnectionProfile, password?: string): Promise<string> => {
      if (!window.unwalldbApi?.connection) {
        throw new Error('UnwallDB connection API not available');
      }
      const id = await window.unwalldbApi.connection.saveProfile(profile, password);
      await loadProfiles();
      return id;
    },
    [loadProfiles]
  );

  const deleteProfile = useCallback(
    async (id: string): Promise<void> => {
      if (!window.unwalldbApi?.connection) {
        throw new Error('UnwallDB connection API not available');
      }
      await window.unwalldbApi.connection.deleteProfile(id);
      await loadProfiles();
    },
    [loadProfiles]
  );

  const testConnection = useCallback(
    async (profile: ConnectionProfile, password?: string): Promise<ConnectionTestResult> => {
      if (!window.unwalldbApi?.connection) {
        throw new Error('UnwallDB connection API not available');
      }
      return window.unwalldbApi.connection.testConnection(profile, password);
    },
    []
  );

  const connect = useCallback(
    async (profileId: string, password?: string): Promise<{ sessionId: string; serverInfo: ServerInfo }> => {
      if (!window.unwalldbApi?.connection) {
        throw new Error('UnwallDB connection API not available');
      }
      const result = await window.unwalldbApi.connection.connect(profileId, password);
      setActiveSessions((prev) => {
        const next = new Map(prev);
        next.set(result.sessionId, {
          sessionId: result.sessionId,
          profileId,
          serverInfo: result.serverInfo,
          status: 'CONNECTED',
        });
        return next;
      });
      setCurrentSessionId(result.sessionId);
      return result;
    },
    []
  );

  const disconnect = useCallback(
    async (sessionId: string): Promise<void> => {
      if (!window.unwalldbApi?.connection) return;
      await window.unwalldbApi.connection.disconnect(sessionId);
      setActiveSessions((prev) => {
        const next = new Map(prev);
        next.delete(sessionId);
        return next;
      });
      setCurrentSessionId((prev) => (prev === sessionId ? null : prev));
    },
    []
  );

  const listDatabases = useCallback(
    async (sessionId: string): Promise<string[]> => {
      if (!window.unwalldbApi?.connection) return [];
      return window.unwalldbApi.connection.listDatabases(sessionId);
    },
    []
  );

  // Subscribe to background / main process connection status events
  useEffect(() => {
    if (!window.unwalldbApi?.connection?.onStatusChange) return;

    const unsub = window.unwalldbApi.connection.onStatusChange((event: ConnectionStatusEvent) => {
      if (event.sessionId) {
        setActiveSessions((prev) => {
          const next = new Map(prev);
          const current = next.get(event.sessionId!);
          if (event.status === 'DISCONNECTED') {
            next.delete(event.sessionId!);
          } else if (current) {
            next.set(event.sessionId!, {
              ...current,
              status: event.status,
              statusMessage: event.message,
            });
          }
          return next;
        });

        if (event.status === 'DISCONNECTED') {
          setCurrentSessionId((prev) => (prev === event.sessionId ? null : prev));
        }
      }
    });

    return () => {
      unsub();
    };
  }, []);

  // Initial load
  useEffect(() => {
    loadProfiles();
  }, [loadProfiles]);

  const value = useMemo<ConnectionContextValue>(
    () => ({
      profiles,
      activeSessions,
      currentSessionId,
      isLoading,
      setCurrentSessionId,
      loadProfiles,
      saveProfile,
      deleteProfile,
      testConnection,
      connect,
      disconnect,
      listDatabases,
    }),
    [
      profiles,
      activeSessions,
      currentSessionId,
      isLoading,
      loadProfiles,
      saveProfile,
      deleteProfile,
      testConnection,
      connect,
      disconnect,
      listDatabases,
    ]
  );

  return <ConnectionContext.Provider value={value}>{children}</ConnectionContext.Provider>;
};

export const useConnection = (): ConnectionContextValue => {
  const context = useContext(ConnectionContext);
  if (!context) {
    throw new Error('useConnection must be used within a ConnectionProvider');
  }
  return context;
};
