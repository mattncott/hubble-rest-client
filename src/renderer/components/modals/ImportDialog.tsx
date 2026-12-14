import { useState, type DragEvent } from 'react';
import { MAX_IMPORT_BYTES } from '../../../shared/constants';
import type { ImportConflictMode, ImportInspection } from '../../../shared/ipc-contract';
import type { ImportKind, ImportSummary } from '../../../shared/models';
import { api, errorText } from '../../api';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { Modal } from '../Modal';

const KIND_LABEL: Record<ImportKind, string> = {
  hubble: 'Hubble export',
  'postman-collection': 'Postman collection',
  'postman-environment': 'Postman environment',
};

type Step =
  | { step: 'pick' }
  | { step: 'conflict'; text: string; inspection: ImportInspection }
  | { step: 'done'; summary: ImportSummary };

/** Drop zone / file picker → auto-detect → (conflict choice) → summary with warnings. */
export function ImportDialog() {
  const close = useUi((s) => s.closeModal);
  const [state, setState] = useState<Step>({ step: 'pick' });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);

  const run = async (text: string, mode: ImportConflictMode): Promise<void> => {
    await useWorkspace.getState().flush();
    const summary = await api().io.import({ text, onConflict: mode });
    await useWorkspace.getState().refresh();
    setState({ step: 'done', summary });
  };

  const handleFile = async (file: File | undefined): Promise<void> => {
    if (!file) return;
    setError(null);
    if (file.size > MAX_IMPORT_BYTES) {
      setError('The file is too large to import.');
      return;
    }
    setBusy(true);
    try {
      const text = await file.text();
      const inspection = await api().io.inspect(text);
      if (inspection.conflicts.length > 0) setState({ step: 'conflict', text, inspection });
      else await run(text, 'replace');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const resolveConflict = async (mode: ImportConflictMode): Promise<void> => {
    if (state.step !== 'conflict') return;
    setBusy(true);
    try {
      await run(state.text, mode);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const onDrop = (e: DragEvent): void => {
    e.preventDefault();
    setDragging(false);
    void handleFile(e.dataTransfer.files[0]);
  };

  return (
    <Modal title="Import" onClose={close} testId="import-dialog">
      {state.step === 'pick' && (
        <label
          className={`drop-zone${dragging ? ' dragging' : ''}`}
          data-testid="import-drop-zone"
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => {
            setDragging(false);
          }}
          onDrop={onDrop}
        >
          <input
            type="file"
            accept=".json,application/json"
            className="visually-hidden"
            data-testid="import-file-input"
            disabled={busy}
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
          <strong>{busy ? 'Importing…' : 'Drop a file here or click to choose'}</strong>
          <span className="hint">
            Hubble export (.hubble.json), Postman collection v2.0/v2.1 or Postman environment
          </span>
        </label>
      )}
      {state.step === 'pick' && (
        <div className="button-row">
          <button
            className="link-button"
            data-testid="import-goto-export"
            onClick={() => {
              useUi.getState().openModal({ kind: 'export' });
            }}
          >
            Export instead…
          </button>
        </div>
      )}

      {state.step === 'conflict' && (
        <div data-testid="import-conflict">
          <p>
            This {KIND_LABEL[state.inspection.kind]} contains items that already exist:{' '}
            <b>{state.inspection.conflicts.join(', ')}</b>.
          </p>
          <div className="button-row">
            <button
              className="button danger"
              disabled={busy}
              data-testid="import-replace"
              onClick={() => void resolveConflict('replace')}
            >
              Replace
            </button>
            <button
              className="button primary"
              disabled={busy}
              data-testid="import-copy"
              onClick={() => void resolveConflict('copy')}
            >
              Import as copy
            </button>
          </div>
        </div>
      )}

      {state.step === 'done' && (
        <div data-testid="import-summary">
          <p>
            Imported {KIND_LABEL[state.summary.kind]}: {state.summary.projects} project(s),{' '}
            {state.summary.requests} request(s), {state.summary.environments} environment(s).
          </p>
          {Object.keys(state.summary.warnings).length > 0 && (
            <div className="warnings" data-testid="import-warnings">
              <h3>Warnings</h3>
              {Object.entries(state.summary.warnings).map(([type, subjects]) => (
                <details key={type}>
                  <summary>
                    {type} ({subjects.length})
                  </summary>
                  <ul>
                    {subjects.map((s, i) => (
                      <li key={i}>{s}</li>
                    ))}
                  </ul>
                </details>
              ))}
            </div>
          )}
          <div className="button-row">
            <button className="button primary" data-testid="import-done" onClick={close}>
              Done
            </button>
          </div>
        </div>
      )}

      {error && (
        <p className="error-text" role="alert" data-testid="import-error">
          {error}
        </p>
      )}
    </Modal>
  );
}
