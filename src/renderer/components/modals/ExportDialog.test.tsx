import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeProject } from '../../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import { useUi } from '../../stores/ui-store';
import { ExportDialog } from './ExportDialog';

let api: FakeApi;
const toasts = () => useUi.getState().toasts.map((t) => `${t.kind}: ${t.message}`);

beforeEach(() => {
  api = installFakeApi();
  resetStores({
    projects: [makeProject({ id: 'p1', name: 'One' }), makeProject({ id: 'p2', name: 'Two' })],
  });
  useUi.getState().openModal({ kind: 'export' });
});

describe('ExportDialog', () => {
  it('exports everything by default and reports where it went', async () => {
    api.io.exportHubble.mockResolvedValue('C:/out/hubble-export.hubble.json');
    render(<ExportDialog />);
    expect(screen.getByTestId('export-hubble-all')).toHaveProperty('checked', true);
    fireEvent.click(screen.getByTestId('export-run'));
    await waitFor(() => {
      expect(useUi.getState().modal).toBeNull();
    });
    expect(api.io.exportHubble).toHaveBeenCalledWith({ projectId: null, includeSecrets: false });
    expect(toasts()).toEqual(['success: Exported to C:/out/hubble-export.hubble.json']);
  });

  it('exports a chosen project, with secrets after a warning', async () => {
    render(<ExportDialog projectId="p1" />);
    expect(screen.getByTestId('export-hubble-project')).toHaveProperty('checked', true);
    fireEvent.change(screen.getByTestId('export-project'), { target: { value: 'p2' } });
    fireEvent.click(screen.getByTestId('export-include-secrets'));
    expect(screen.getByTestId('export-secrets-warning')).toBeTruthy();
    fireEvent.click(screen.getByTestId('export-run'));
    await waitFor(() => {
      expect(api.io.exportHubble).toHaveBeenCalledWith({ projectId: 'p2', includeSecrets: true });
    });
    // Cancelled save dialog (null): the dialog stays open, no toast.
    await waitFor(() => {
      expect(screen.getByTestId('export-run').textContent).toBe('Export…');
    });
    expect(useUi.getState().modal).not.toBeNull();
    expect(toasts()).toEqual([]);
  });

  it('exports to Postman', async () => {
    api.io.exportPostman.mockResolvedValue({ folder: 'C:/out', warnings: {} });
    render(<ExportDialog />);
    fireEvent.click(screen.getByTestId('export-postman'));
    fireEvent.click(screen.getByTestId('export-hubble-project'));
    fireEvent.click(screen.getByTestId('export-hubble-all'));
    fireEvent.click(screen.getByTestId('export-postman'));
    fireEvent.click(screen.getByTestId('export-run'));
    await waitFor(() => {
      expect(toasts()).toEqual(['success: Exported to C:/out']);
    });
    expect(api.io.exportPostman).toHaveBeenCalledWith({ includeSecrets: false });
  });

  it('lists what Postman cannot express in the export toast', async () => {
    api.io.exportPostman.mockResolvedValue({
      folder: 'C:/out',
      warnings: { 'Dynamic variables exported empty': ['API: token', 'Dev: when'] },
    });
    render(<ExportDialog />);
    fireEvent.click(screen.getByTestId('export-postman'));
    fireEvent.click(screen.getByTestId('export-run'));
    await waitFor(() => {
      expect(toasts()).toEqual([
        'warning: Exported to C:/out. Dynamic variables exported empty: API: token, Dev: when',
      ]);
    });
  });

  it('reports a failed export', async () => {
    api.io.exportPostman.mockRejectedValue(new Error('EACCES'));
    render(<ExportDialog />);
    fireEvent.click(screen.getByTestId('export-postman'));
    fireEvent.click(screen.getByTestId('export-run'));
    await waitFor(() => {
      expect(toasts()).toEqual(['error: Export failed: EACCES']);
    });
  });

  it('disables per-project export without projects, and cancels', () => {
    resetStores();
    useUi.getState().openModal({ kind: 'export' });
    render(<ExportDialog />);
    expect(screen.getByTestId('export-hubble-project')).toHaveProperty('disabled', true);
    fireEvent.click(screen.getByTestId('export-cancel'));
    expect(useUi.getState().modal).toBeNull();
  });
});
