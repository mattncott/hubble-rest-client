import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeProject } from '../../../../test/support/builders';
import { installFakeApi, resetStores, type FakeApi } from '../../../../test/support/renderer';
import { MAX_IMPORT_BYTES } from '../../../shared/constants';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { ImportDialog } from './ImportDialog';

let api: FakeApi;
beforeEach(() => {
  api = installFakeApi();
  resetStores();
  useUi.getState().openModal({ kind: 'import' });
});

const file = (text: string, name = 'c.json') =>
  new File([text], name, { type: 'application/json' });
const choose = (f: File) => {
  fireEvent.change(screen.getByTestId('import-file-input'), { target: { files: [f] } });
};

describe('ImportDialog', () => {
  it('imports a file without conflicts straight away and shows the summary with warnings', async () => {
    const imported = makeProject({ name: 'Imported' });
    api.workspace.list.mockResolvedValue([imported]);
    api.io.import.mockResolvedValue({
      kind: 'postman-collection',
      projects: 1,
      environments: 0,
      requests: 3,
      warnings: { 'Scripts dropped': ['Login', 'Logout'] },
    });
    render(<ImportDialog />);
    choose(file('{"x":1}'));

    const summary = await screen.findByTestId('import-summary');
    expect(summary.textContent).toContain(
      'Imported Postman collection: 1 project(s), 3 request(s), 0 environment(s).',
    );
    expect(screen.getByTestId('import-warnings').textContent).toContain('Scripts dropped (2)');
    expect(api.io.import).toHaveBeenCalledWith({ text: '{"x":1}', onConflict: 'replace' });
    expect(useWorkspace.getState().projects).toEqual([imported]);

    fireEvent.click(screen.getByTestId('import-done'));
    expect(useUi.getState().modal).toBeNull();
  });

  it('asks how to resolve conflicts, then imports as a copy', async () => {
    api.io.inspect.mockResolvedValue({ kind: 'hubble', conflicts: ['Shop', 'Dev'] });
    render(<ImportDialog />);
    choose(file('{}'));
    expect((await screen.findByTestId('import-conflict')).textContent).toContain(
      'This Hubble export contains items that already exist: Shop, Dev.',
    );
    fireEvent.click(screen.getByTestId('import-copy'));
    await screen.findByTestId('import-summary');
    expect(api.io.import).toHaveBeenCalledWith({ text: '{}', onConflict: 'copy' });
    expect(screen.queryByTestId('import-warnings')).toBeNull();
  });

  it('can replace on conflict, and shows an error if the import fails', async () => {
    api.io.inspect.mockResolvedValue({ kind: 'postman-environment', conflicts: ['Dev'] });
    api.io.import.mockRejectedValue(
      new Error("Error invoking remote method 'io:import': Error: disk full"),
    );
    render(<ImportDialog />);
    choose(file('{}'));
    fireEvent.click(await screen.findByTestId('import-replace'));
    expect((await screen.findByTestId('import-error')).textContent).toBe('disk full');
  });

  it('shows why an unrecognised file was rejected', async () => {
    api.io.inspect.mockRejectedValue(new Error('Unrecognised file.'));
    render(<ImportDialog />);
    choose(file('[]'));
    expect((await screen.findByTestId('import-error')).textContent).toBe('Unrecognised file.');
  });

  it('refuses files over the size limit without reading them', () => {
    render(<ImportDialog />);
    const big = file('x');
    Object.defineProperty(big, 'size', { value: MAX_IMPORT_BYTES + 1 });
    choose(big);
    expect(screen.getByTestId('import-error').textContent).toBe('The file is too large to import.');
    expect(api.io.inspect).not.toHaveBeenCalled();
  });

  it('accepts a dropped file and highlights the drop zone while dragging', async () => {
    render(<ImportDialog />);
    const zone = screen.getByTestId('import-drop-zone');
    fireEvent.dragOver(zone);
    expect(zone.className).toContain('dragging');
    fireEvent.dragLeave(zone);
    expect(zone.className).not.toContain('dragging');
    fireEvent.drop(zone, { dataTransfer: { files: [file('{}')] } });
    await screen.findByTestId('import-summary');
  });

  it('ignores an empty file selection and can switch to export', () => {
    render(<ImportDialog />);
    fireEvent.change(screen.getByTestId('import-file-input'), { target: { files: [] } });
    expect(api.io.inspect).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('import-goto-export'));
    expect(useUi.getState().modal).toEqual({ kind: 'export' });
  });
});
