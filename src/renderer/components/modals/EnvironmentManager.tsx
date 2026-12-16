import { useState } from 'react';
import type { Environment, Id } from '../../../shared/models';
import { newId } from '../../../shared/tree';
import { useTabs } from '../../stores/tabs-store';
import { tokenValue } from '../../themes/apply-theme';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { Modal } from '../Modal';
import { VariablesTable } from '../VariablesTable';

const PROJECT = 'project';

/** Global environments (left) and the current project's variables, edited in one modal. */
export function EnvironmentManager({
  projectId: requestedProjectId,
}: {
  projectId?: Id | undefined;
}) {
  const environments = useWorkspace((s) => s.environments);
  const activeTabProject = useTabs(
    (s) => s.tabs.find((t) => t.requestId === s.activeId)?.projectId,
  );
  const selectedProject = useUi((s) => s.selection?.projectId);
  const projectId = requestedProjectId ?? activeTabProject ?? selectedProject;
  const project = useWorkspace((s) => s.projects.find((p) => p.id === projectId));
  const close = useUi((s) => s.closeModal);
  const [selected, setSelected] = useState<string | undefined>(
    requestedProjectId ? PROJECT : environments[0]?.id,
  );
  const env = environments.find((e) => e.id === selected);
  const store = useWorkspace.getState();

  const save = (next: Environment): void => {
    void store.saveEnvironment(next, true);
  };

  const create = async (): Promise<void> => {
    const env: Environment = {
      id: newId(),
      name: `Environment ${environments.length + 1}`,
      variables: [],
    };
    // Select before saving: typing straight after "New" must edit the new environment.
    setSelected(env.id);
    await store.saveEnvironment(env);
  };

  const remove = async (target: Environment): Promise<void> => {
    if (
      !(await useUi
        .getState()
        .confirm(`Delete environment "${target.name}"? This cannot be undone.`))
    )
      return;
    await store.deleteEnvironment(target.id);
    setSelected(environments.find((e) => e.id !== target.id)?.id);
  };

  return (
    <Modal title="Environments" onClose={close} wide testId="environment-manager">
      <div className="env-manager">
        <nav className="env-list" aria-label="Environments">
          {project && (
            <button
              className={`env-list-item${selected === PROJECT ? ' active' : ''}`}
              data-testid="env-list-project"
              onClick={() => {
                setSelected(PROJECT);
              }}
            >
              <span className="env-dot project" /> Project variables
              <small>{project.name}</small>
            </button>
          )}
          <div className="env-list-heading">Global environments</div>
          {environments.map((e) => (
            <button
              key={e.id}
              className={`env-list-item${selected === e.id ? ' active' : ''}`}
              data-testid={`env-list-${e.id}`}
              onClick={() => {
                setSelected(e.id);
              }}
            >
              <span className="env-dot" style={e.color ? { background: e.color } : undefined} />{' '}
              {e.name}
            </button>
          ))}
          <button className="button env-new" data-testid="env-new" onClick={() => void create()}>
            + New environment
          </button>
        </nav>

        <div className="env-detail">
          {selected === PROJECT && project ? (
            <>
              <p className="hint">
                Project variables override the active environment for requests in{' '}
                <b>{project.name}</b>.
              </p>
              <div className="table-scroll">
                <VariablesTable
                  rows={project.variables}
                  testId="project-vars"
                  projectId={project.id}
                  onChange={(variables) => {
                    store.updateProject(project.id, (p) => ({ ...p, variables }));
                  }}
                />
              </div>
            </>
          ) : env ? (
            <>
              <div className="env-detail-header">
                <input
                  className="input"
                  aria-label="Environment name"
                  data-testid="env-name"
                  value={env.name}
                  onChange={(e) => {
                    save({ ...env, name: e.target.value });
                  }}
                />
                <input
                  type="color"
                  className="color-input"
                  aria-label="Environment colour"
                  data-testid="env-color"
                  value={env.color ?? tokenValue('text-faint').toLowerCase()}
                  onChange={(e) => {
                    save({ ...env, color: e.target.value });
                  }}
                />
                <button
                  className="button danger"
                  data-testid="env-delete"
                  onClick={() => void remove(env)}
                >
                  Delete
                </button>
              </div>
              <div className="table-scroll">
                <VariablesTable
                  key={env.id}
                  rows={env.variables}
                  testId="env-vars"
                  onChange={(variables) => {
                    save({ ...env, variables });
                  }}
                />
              </div>
            </>
          ) : (
            <div className="empty-state">
              Create an environment to define variables like {'{{base_url}}'}.
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}
