import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { Menu } from '../Menu';

/** Global environment picker at the top of the explorer (also opened with Ctrl+E). */
export function EnvPicker() {
  const environments = useWorkspace((s) => s.environments);
  const activeId = useWorkspace((s) => s.settings.activeEnvironmentId);
  const open = useUi((s) => s.envPickerOpen);
  const active = environments.find((e) => e.id === activeId);
  const setOpen = useUi.getState().setEnvPickerOpen;
  const choose = (id: string | null): void => {
    void useWorkspace.getState().updateSettings({ activeEnvironmentId: id });
  };

  return (
    <div className="env-picker-wrap">
      <button
        className="env-picker"
        data-testid="env-picker"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Environment (Ctrl+E)"
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span
          className="env-dot"
          style={active?.color ? { background: active.color } : undefined}
        />
        <span className="env-name">{active ? active.name : 'No environment'}</span>
        <span className="caret">▾</span>
      </button>
      {open && (
        <Menu
          label="Environments"
          onClose={() => {
            setOpen(false);
          }}
          items={[
            {
              label: 'No environment',
              testId: 'env-option-none',
              onSelect: () => {
                choose(null);
              },
            },
            ...environments.map((env) => ({
              label: `${env.id === activeId ? '✓ ' : ''}${env.name}`,
              testId: `env-option-${env.id}`,
              onSelect: () => {
                choose(env.id);
              },
            })),
            {
              label: 'Manage environments…',
              testId: 'env-manage',
              onSelect: () => {
                useUi.getState().openModal({ kind: 'environments' });
              },
            },
          ]}
        />
      )}
    </div>
  );
}
