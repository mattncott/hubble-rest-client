import { useState } from 'react';
import type { Id } from '../../../shared/models';
import { api, errorText } from '../../api';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { Modal } from '../Modal';

type Target = 'hubble-all' | 'hubble-project' | 'postman';

/** Export everything or one project to `.hubble.json`, or everything to Postman files. */
export function ExportDialog({ projectId }: { projectId?: Id | undefined }) {
  const close = useUi((s) => s.closeModal);
  const projects = useWorkspace((s) => s.projects);
  const [target, setTarget] = useState<Target>(projectId ? 'hubble-project' : 'hubble-all');
  const [chosenProject, setChosenProject] = useState<Id | undefined>(projectId ?? projects[0]?.id);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (): Promise<void> => {
    setBusy(true);
    try {
      await useWorkspace.getState().flush();
      if (target === 'postman') {
        const saved = await api().io.exportPostman({ includeSecrets });
        if (saved) {
          const notes = Object.entries(saved.warnings).map(
            ([type, subjects]) => `${type}: ${subjects.join(', ')}`,
          );
          useUi
            .getState()
            .toast(
              notes.length > 0 ? 'warning' : 'success',
              [`Exported to ${saved.folder}`, ...notes].join('. '),
            );
          close();
        }
        return;
      }
      const saved = await api().io.exportHubble({
        projectId: target === 'hubble-project' ? (chosenProject ?? null) : null,
        includeSecrets,
      });
      if (saved) {
        useUi.getState().toast('success', `Exported to ${saved}`);
        close();
      }
    } catch (err) {
      useUi.getState().toast('error', `Export failed: ${errorText(err)}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      title="Export"
      onClose={close}
      testId="export-dialog"
      footer={
        <>
          <button className="button" data-testid="export-cancel" onClick={close}>
            Cancel
          </button>
          <button
            className="button primary"
            data-testid="export-run"
            disabled={busy || (target === 'hubble-project' && !chosenProject)}
            onClick={() => void run()}
          >
            {busy ? 'Exporting…' : 'Export…'}
          </button>
        </>
      }
    >
      <fieldset className="radio-group">
        <legend>What to export</legend>
        <label>
          <input
            type="radio"
            name="export-target"
            checked={target === 'hubble-all'}
            data-testid="export-hubble-all"
            onChange={() => {
              setTarget('hubble-all');
            }}
          />
          Everything (all projects and environments) as <code>.hubble.json</code>
        </label>
        <label>
          <input
            type="radio"
            name="export-target"
            checked={target === 'hubble-project'}
            data-testid="export-hubble-project"
            disabled={projects.length === 0}
            onChange={() => {
              setTarget('hubble-project');
            }}
          />
          One project as <code>.hubble.json</code>
        </label>
        {target === 'hubble-project' && (
          <select
            className="select indent"
            aria-label="Project"
            data-testid="export-project"
            value={chosenProject}
            onChange={(e) => {
              setChosenProject(e.target.value);
            }}
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        )}
        <label>
          <input
            type="radio"
            name="export-target"
            checked={target === 'postman'}
            data-testid="export-postman"
            onChange={() => {
              setTarget('postman');
            }}
          />
          Postman: one collection per project + one file per environment, into a folder
        </label>
      </fieldset>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={includeSecrets}
          data-testid="export-include-secrets"
          onChange={(e) => {
            setIncludeSecrets(e.target.checked);
          }}
        />
        Include secret values
      </label>
      {includeSecrets && (
        <p className="warning-text" data-testid="export-secrets-warning">
          Secrets will be written as plain text. Anyone with the file can read them.
        </p>
      )}
    </Modal>
  );
}
