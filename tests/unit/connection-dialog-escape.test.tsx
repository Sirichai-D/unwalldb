import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ConnectionProvider } from '../../src/renderer/contexts/ConnectionContext';
import { ConnectionDialog } from '../../src/renderer/components/dialogs/ConnectionDialog/ConnectionDialog';

describe('New Connection dialog: Escape', () => {
  const open = async (isOpen = true) => {
    const onClose = vi.fn();
    await act(async () => {
      render(
        <ConnectionProvider>
          <ConnectionDialog isOpen={isOpen} onClose={onClose} />
        </ConnectionProvider>
      );
    });
    return onClose;
  };

  it('closes like Cancel, even when focus is outside the dialog', async () => {
    const onClose = await open();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('does nothing while the dialog is closed', async () => {
    const onClose = await open(false);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('does nothing while saving, when Cancel is disabled', async () => {
    vi.spyOn(window.unwalldbApi.connection, 'saveProfile').mockReturnValue(new Promise(() => {}) as any);
    const onClose = await open();
    fireEvent.change(screen.getByTestId('input-connection-name'), { target: { value: 'x' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('btn-save-profile'));
    });
    expect(screen.getByTestId('btn-cancel')).toBeDisabled();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
  });
});
