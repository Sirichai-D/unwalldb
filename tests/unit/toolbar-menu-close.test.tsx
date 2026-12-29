// @vitest-environment jsdom
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AppToolbar } from '../../src/renderer/components/shell/AppToolbar';

const toolbar = () =>
  render(
    <AppToolbar
      targetContext={{}}
      onNewConnection={vi.fn()}
      onConnectSelected={vi.fn()}
      onDisconnectSelected={vi.fn()}
      onEditSelectedConnection={vi.fn()}
      onNewQuery={vi.fn()}
      onNewTable={vi.fn()}
      onOpenSelectedTable={vi.fn()}
      onDesignSelectedTable={vi.fn()}
      onOpenServerObjects={vi.fn()}
      onOpenImportWizard={vi.fn()}
      onOpenExportWizard={vi.fn()}
      onOpenDumpSql={vi.fn()}
      onOpenExecuteSql={vi.fn()}
      onOpenDataTransfer={vi.fn()}
      onOpenSynchronize={vi.fn()}
      onOpenModel={vi.fn()}
      onOpenBackup={vi.fn()}
      onOpenAdministration={vi.fn()}
      onOpenAbout={vi.fn()}
      onOpenAiSettings={vi.fn()}
    />
  );
const menuOpen = () => screen.queryAllByRole('menu').length > 0;

describe('Toolbar drop-down menus', () => {
  it('fold away when the empty part of the toolbar row is clicked', () => {
    toolbar();
    fireEvent.click(screen.getByTestId('toolbar-connection-menu-btn'));
    expect(menuOpen()).toBe(true);
    fireEvent.mouseDown(screen.getByTestId('app-toolbar'));
    expect(menuOpen()).toBe(false);
  });

  it('fold away when another toolbar button is pressed', () => {
    toolbar();
    fireEvent.click(screen.getByTestId('toolbar-connection-menu-btn'));
    fireEvent.mouseDown(screen.getByTestId('toolbar-about-btn'));
    expect(menuOpen()).toBe(false);
  });

  it('stay open while the menu itself is used', () => {
    toolbar();
    fireEvent.click(screen.getByTestId('toolbar-connection-menu-btn'));
    fireEvent.mouseDown(screen.getAllByRole('menu')[0]);
    expect(menuOpen()).toBe(true);
  });

  it('shows New Query like every other toolbar button, with no filled background', () => {
    toolbar();
    const btn = screen.getByTestId('toolbar-new-query-btn');
    expect(btn).not.toHaveClass('primary');
    expect(btn.querySelector('svg')?.getAttribute('style')).toMatch(/--toolbar-icon-amber/);
  });
});
