/** 1.3: one subscription to status events, whatever session is current. */
import { it, expect, afterEach, vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { ConnectionProvider, useConnection } from '../../src/renderer/contexts/ConnectionContext';
import type { ConnectionStatusEvent } from '../../src/shared/types/connection';

afterEach(() => vi.restoreAllMocks());

function setup() {
  const listeners = new Set<(event: ConnectionStatusEvent) => void>();
  const subscribe = vi.spyOn(window.unwalldbApi.connection, 'onStatusChange').mockImplementation((listener) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  });
  vi.spyOn(window.unwalldbApi.connection, 'connect').mockImplementation(async (id) => ({ sessionId: `s-${id}`, serverInfo: {} }) as any);
  const { result, unmount } = renderHook(useConnection, { wrapper: ConnectionProvider });
  const connect = (id: string) => act(async () => void (await result.current.connect(id)));
  const disconnected = (sessionId: string) =>
    act(async () => listeners.forEach((listener) => listener({ sessionId, status: 'DISCONNECTED' } as ConnectionStatusEvent)));
  return { result, unmount, listeners, subscribe, connect, disconnected };
}

it('subscribes once across session switches, and unsubscribes on unmount', async () => {
  const { result, unmount, listeners, subscribe, connect } = setup();
  await connect('a');
  await connect('b');
  await act(async () => result.current.setCurrentSessionId('s-a'));
  expect(subscribe).toHaveBeenCalledTimes(1);
  expect(listeners.size).toBe(1);
  unmount();
  expect(listeners.size).toBe(0);
});

it('DISCONNECTED clears the current session, and only that one', async () => {
  const { result, connect, disconnected } = setup();
  await connect('a');
  await connect('b');
  await disconnected('s-a');
  expect(result.current.currentSessionId).toBe('s-b');
  expect([...result.current.activeSessions.keys()]).toEqual(['s-b']);
  await disconnected('s-b');
  expect(result.current.currentSessionId).toBeNull();
  expect(result.current.activeSessions.size).toBe(0);
});
