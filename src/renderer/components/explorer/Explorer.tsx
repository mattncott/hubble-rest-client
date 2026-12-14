import { useState } from 'react';
import { useUi } from '../../stores/ui-store';
import { Menu } from '../Menu';
import { newFolder, newProject, newRequest } from './actions';
import { EnvPicker } from './EnvPicker';
import { Tree } from './Tree';

/** Left pane: environment picker, filter, + menu and the project tree. */
export function Explorer({ width }: { width: number }) {
  const filter = useUi((s) => s.filter);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);

  return (
    <aside className="explorer" style={{ width }} aria-label="Explorer" data-testid="explorer">
      <EnvPicker />
      <div className="explorer-filter">
        <input
          className="input"
          type="search"
          placeholder="Filter"
          aria-label="Filter requests"
          data-testid="explorer-filter"
          value={filter}
          onChange={(e) => {
            useUi.getState().setFilter(e.target.value);
          }}
        />
        <button
          className="icon-button bordered"
          aria-label="New…"
          aria-haspopup="menu"
          data-testid="explorer-add"
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setMenu({ x: rect.left, y: rect.bottom + 4 });
          }}
        >
          +
        </button>
      </div>
      <Tree />
      {menu && (
        <Menu
          label="New"
          x={menu.x}
          y={menu.y}
          onClose={() => {
            setMenu(null);
          }}
          items={[
            { label: 'New Project', testId: 'add-project', onSelect: () => void newProject() },
            { label: 'New Folder', testId: 'add-folder', onSelect: () => void newFolder() },
            {
              label: 'New Request',
              shortcut: 'Ctrl+N',
              testId: 'add-request',
              onSelect: () => void newRequest(),
            },
            {
              label: 'Import…',
              testId: 'add-import',
              onSelect: () => {
                useUi.getState().openModal({ kind: 'import' });
              },
            },
          ]}
        />
      )}
    </aside>
  );
}
