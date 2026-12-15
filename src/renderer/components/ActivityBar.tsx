import { useUi } from '../stores/ui-store';

/** Slim left rail: workspace, environments, import/export, cookies; settings pinned to the bottom. */
export function ActivityBar() {
  const modal = useUi((s) => s.modal);
  const { openModal, closeModal } = useUi.getState();
  const items = [
    { id: 'workspace', icon: '▤', label: 'Workspace', active: modal === null, run: closeModal },
    {
      id: 'environments',
      icon: '◐',
      label: 'Environments',
      active: modal?.kind === 'environments',
      run: () => {
        openModal({ kind: 'environments' });
      },
    },
    {
      id: 'import-export',
      icon: '⇅',
      label: 'Import / Export',
      active: modal?.kind === 'import' || modal?.kind === 'export',
      run: () => {
        openModal({ kind: 'import' });
      },
    },
    {
      id: 'cookies',
      icon: '◔',
      label: 'Cookies',
      active: modal?.kind === 'cookies',
      run: () => {
        openModal({ kind: 'cookies' });
      },
    },
  ];
  return (
    <nav className="activity-bar" aria-label="Activity bar">
      {items.map((item) => (
        <button
          key={item.id}
          className={`activity${item.active ? ' active' : ''}`}
          title={item.label}
          aria-label={item.label}
          data-testid={`activity-${item.id}`}
          onClick={item.run}
        >
          {item.icon}
        </button>
      ))}
      <button
        className={`activity bottom${modal?.kind === 'settings' ? ' active' : ''}`}
        title="Settings"
        aria-label="Settings"
        data-testid="activity-settings"
        onClick={() => {
          openModal({ kind: 'settings' });
        }}
      >
        ⚙
      </button>
    </nav>
  );
}
