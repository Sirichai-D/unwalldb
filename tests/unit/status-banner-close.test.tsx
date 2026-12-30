/** Result messages of the Sync / ER / Profile screens: a close button, and a success closes by itself */
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { useState } from 'react';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { StatusBanner, BANNER_SUCCESS_MS, type BannerState } from '../../src/renderer/components/phase6/screen-shared';
import { SyncAndModelingModal } from '../../src/renderer/components/phase6/SyncAndModelingModal';

const Harness = ({ start }: { start: BannerState }) => {
  const [banner, setBanner] = useState<BannerState | null>(start);
  return <StatusBanner banner={banner} onClose={() => setBanner(null)} />;
};

afterEach(() => vi.useRealTimers());

describe('StatusBanner', () => {
  it('closes a success message by itself, but keeps an error until it is closed', () => {
    vi.useFakeTimers();
    const { unmount } = render(<Harness start={{ type: 'success', message: 'Loaded ER Diagram' }} />);
    act(() => void vi.advanceTimersByTime(BANNER_SUCCESS_MS - 100));
    expect(screen.getByTestId('p6-sync-status-banner')).toBeInTheDocument();
    act(() => void vi.advanceTimersByTime(200));
    expect(screen.queryByTestId('p6-sync-status-banner')).toBeNull();
    unmount();

    render(<Harness start={{ type: 'error', message: 'Failed' }} />);
    act(() => void vi.advanceTimersByTime(BANNER_SUCCESS_MS * 3));
    expect(screen.getByTestId('p6-sync-status-banner')).toHaveTextContent('Failed');
    fireEvent.click(screen.getByTestId('p6-banner-close'));
    expect(screen.queryByTestId('p6-sync-status-banner')).toBeNull();
  });
});

describe('ER Model message', () => {
  it('"Loaded ER Diagram" has a close button that removes it', async () => {
    const api = (window as any).unwalldbApi;
    (window as any).unwalldbApi = {
      ...api,
      table: { ...api.table, listObjects: async () => [{ name: 't0', kind: 'table' }] },
      phase6: {
        ...api.phase6,
        buildERDiagram: async () => ({
          success: true,
          database: 'main',
          dialect: 'postgres',
          nodes: [{ tableName: 't0', x: 0, y: 0, width: 210, height: 80, columns: [{ name: 'id', type: 'INTEGER', isPrimaryKey: true, isForeignKey: false, nullable: false }] }],
          edges: [],
          ddlScript: '',
          executionTimeMs: 1,
        }),
      },
    };
    render(<SyncAndModelingModal isOpen sessionId="s" database="main" dialect="postgres" initialTab="er" mode="model" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByTestId('p6-sync-status-banner')).toHaveTextContent('Loaded ER Diagram'));
    fireEvent.click(screen.getByTestId('p6-banner-close'));
    expect(screen.queryByTestId('p6-sync-status-banner')).toBeNull();
  });
});
