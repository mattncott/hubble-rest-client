import { useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import type { Id } from '../../../shared/models';
import { copyAsCurl, useTabs } from '../../stores/tabs-store';
import { useUi } from '../../stores/ui-store';
import { useWorkspace } from '../../stores/workspace-store';
import { Menu, type MenuItem } from '../Menu';
import { MethodBadge } from '../MethodBadge';
import { deleteWithConfirm, newFolder, newRequest } from './actions';
import { buildTreeRows, type TreeRow } from './tree-rows';

interface DragSource {
  projectId: Id;
  itemId: Id;
}

/** Projects → folders → requests as an ARIA tree with keyboard nav, context menu and drag and drop. */
export function Tree() {
  const projects = useWorkspace((s) => s.projects);
  const expanded = useUi((s) => s.expanded);
  const filter = useUi((s) => s.filter);
  const selection = useUi((s) => s.selection);
  const renamingId = useUi((s) => s.renamingId);
  const rows = useMemo(
    () => buildTreeRows(projects, expanded, filter),
    [projects, expanded, filter],
  );
  const [menu, setMenu] = useState<{ row: TreeRow; x: number; y: number } | null>(null);
  const [dropTarget, setDropTarget] = useState<Id | null>(null);
  const dragSource = useRef<DragSource | null>(null);
  const treeRef = useRef<HTMLDivElement>(null);

  const selectedId = selection ? (selection.itemId ?? selection.projectId) : null;
  const ui = useUi.getState();

  const focusRow = (row: TreeRow | undefined): void => {
    if (!row) return;
    ui.select({ projectId: row.projectId, itemId: row.kind === 'project' ? null : row.id });
    treeRef.current?.querySelector<HTMLElement>(`[data-row-id="${row.id}"]`)?.focus();
  };

  const activate = (row: TreeRow, pinned: boolean): void => {
    ui.select({ projectId: row.projectId, itemId: row.kind === 'project' ? null : row.id });
    if (row.kind === 'request') useTabs.getState().open(row.projectId, row.id, pinned);
    else if (!pinned) ui.setExpanded(row.id, !row.expanded);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>, row: TreeRow, index: number): void => {
    // Leave modified keys (Ctrl+Enter, Ctrl+N, …) to the global shortcuts.
    if (renamingId || e.ctrlKey || e.metaKey || e.altKey) return;
    const parentRow = (): TreeRow | undefined =>
      rows.find(
        (r) => r.id === (row.parentId ?? (row.kind === 'project' ? undefined : row.projectId)),
      );
    switch (e.key) {
      case 'ArrowDown':
        focusRow(rows[index + 1]);
        break;
      case 'ArrowUp':
        focusRow(rows[index - 1]);
        break;
      case 'Home':
        focusRow(rows[0]);
        break;
      case 'End':
        focusRow(rows[rows.length - 1]);
        break;
      case 'ArrowRight':
        if (row.kind === 'request') return;
        if (!row.expanded) ui.setExpanded(row.id, true);
        else focusRow(rows[index + 1]?.depth === row.depth + 1 ? rows[index + 1] : undefined);
        break;
      case 'ArrowLeft':
        if (row.kind !== 'request' && row.expanded) ui.setExpanded(row.id, false);
        else focusRow(parentRow());
        break;
      case 'Enter':
        activate(row, true);
        break;
      case ' ':
        activate(row, false);
        break;
      case 'Delete':
        void deleteWithConfirm(row.projectId, row.kind === 'project' ? null : row.id);
        break;
      case 'ContextMenu': {
        const rect = e.currentTarget.getBoundingClientRect();
        setMenu({ row, x: rect.left + 24, y: rect.bottom });
        break;
      }
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  // ── Drag and drop ───────────────────────────────────────────────────

  const dropInto = (row: TreeRow): { projectId: Id; parentId: Id | null } =>
    row.kind === 'project'
      ? { projectId: row.projectId, parentId: null }
      : row.kind === 'folder'
        ? { projectId: row.projectId, parentId: row.id }
        : { projectId: row.projectId, parentId: row.parentId };

  const onDragOver = (e: DragEvent, row: TreeRow): void => {
    if (!dragSource.current || dragSource.current.itemId === row.id) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDropTarget(row.id);
  };

  const onDrop = (e: DragEvent, row: TreeRow): void => {
    e.preventDefault();
    setDropTarget(null);
    const source = dragSource.current;
    dragSource.current = null;
    if (!source) return;
    const target = dropInto(row);
    useWorkspace
      .getState()
      .move(source.projectId, source.itemId, target.projectId, target.parentId);
    ui.setExpanded(target.parentId ?? target.projectId, true);
  };

  // ── Context menu ────────────────────────────────────────────────────

  const menuItems = (row: TreeRow): MenuItem[] => {
    const at = { projectId: row.projectId, itemId: row.kind === 'project' ? null : row.id };
    const itemId = at.itemId;
    const items: MenuItem[] = [];
    if (row.kind !== 'request') {
      items.push(
        { label: 'New Request', testId: 'ctx-new-request', onSelect: () => void newRequest(at) },
        { label: 'New Folder', testId: 'ctx-new-folder', onSelect: () => void newFolder(at) },
      );
    }
    items.push(
      {
        label: 'Rename',
        shortcut: 'F2',
        testId: 'ctx-rename',
        onSelect: () => {
          ui.setRenaming(row.id);
        },
      },
      {
        label: 'Duplicate',
        testId: 'ctx-duplicate',
        onSelect: () => void useWorkspace.getState().duplicate(row.projectId, itemId),
      },
    );
    if (row.kind === 'request') {
      items.push({
        label: 'Copy as cURL (bash)',
        testId: 'ctx-copy-curl',
        onSelect: () => void copyAsCurl(row.projectId, row.id),
      });
    }
    if (row.kind === 'project') {
      items.push(
        {
          label: 'Variables…',
          testId: 'ctx-variables',
          onSelect: () => {
            ui.openModal({ kind: 'environments', projectId: row.projectId });
          },
        },
        {
          label: 'Export…',
          testId: 'ctx-export',
          onSelect: () => {
            ui.openModal({ kind: 'export', projectId: row.projectId });
          },
        },
      );
    }
    items.push({
      label: 'Delete',
      shortcut: 'Del',
      danger: true,
      testId: 'ctx-delete',
      onSelect: () => void deleteWithConfirm(row.projectId, itemId),
    });
    return items;
  };

  if (rows.length === 0) {
    return (
      <div className="tree-empty" data-testid="tree-empty">
        {filter
          ? 'No requests match the filter.'
          : 'No projects yet. Use + to create one or import a collection.'}
      </div>
    );
  }

  const tabStop = rows.some((r) => r.id === selectedId) ? selectedId : rows[0]?.id;

  return (
    <div
      className="tree"
      role="tree"
      aria-label="Projects"
      ref={treeRef}
      data-testid="explorer-tree"
    >
      {rows.map((row, index) => {
        const selected = row.id === selectedId;
        return (
          <div
            key={row.id}
            role="treeitem"
            aria-level={row.depth + 1}
            aria-selected={selected}
            {...(row.kind === 'request' ? {} : { 'aria-expanded': row.expanded })}
            tabIndex={row.id === tabStop ? 0 : -1}
            data-row-id={row.id}
            data-testid={`tree-${row.kind}-${row.id}`}
            className={`tree-row tree-${row.kind}${selected ? ' selected' : ''}${dropTarget === row.id ? ' drop-target' : ''}`}
            style={{ paddingLeft: 8 + row.depth * 14 }}
            draggable={row.kind !== 'project' && renamingId !== row.id}
            onClick={() => {
              activate(row, false);
            }}
            onDoubleClick={() => {
              activate(row, true);
            }}
            onKeyDown={(e) => {
              onKeyDown(e, row, index);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              ui.select({
                projectId: row.projectId,
                itemId: row.kind === 'project' ? null : row.id,
              });
              setMenu({ row, x: e.clientX, y: e.clientY });
            }}
            onDragStart={(e) => {
              dragSource.current = { projectId: row.projectId, itemId: row.id };
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', row.name);
            }}
            onDragEnd={() => {
              dragSource.current = null;
              setDropTarget(null);
            }}
            onDragOver={(e) => {
              onDragOver(e, row);
            }}
            onDragLeave={() => {
              setDropTarget((t) => (t === row.id ? null : t));
            }}
            onDrop={(e) => {
              onDrop(e, row);
            }}
          >
            <span className="chevron" aria-hidden="true">
              {row.kind === 'request' ? '' : row.expanded ? '▾' : '▸'}
            </span>
            {row.kind === 'request' ? (
              <MethodBadge method={row.method ?? 'GET'} short />
            ) : (
              <span className="folder-icon" aria-hidden="true">
                {row.kind === 'project' ? '◆' : '▣'}
              </span>
            )}
            {renamingId === row.id ? (
              <RenameInput row={row} />
            ) : (
              <span className={`tree-name${row.kind === 'project' ? ' strong' : ''}`}>
                {row.name}
              </span>
            )}
          </div>
        );
      })}
      {menu && (
        <Menu
          label={`${menu.row.name} actions`}
          x={menu.x}
          y={menu.y}
          items={menuItems(menu.row)}
          onClose={() => {
            setMenu(null);
          }}
        />
      )}
    </div>
  );
}

function RenameInput({ row }: { row: TreeRow }) {
  const [value, setValue] = useState(row.name);
  const done = useRef(false);
  const finish = (commit: boolean): void => {
    if (done.current) return;
    done.current = true;
    if (commit)
      useWorkspace.getState().rename(row.projectId, row.kind === 'project' ? null : row.id, value);
    useUi.getState().setRenaming(null);
    document.querySelector<HTMLElement>(`[data-row-id="${row.id}"]`)?.focus();
  };
  return (
    <input
      className="rename-input"
      aria-label="New name"
      data-testid="rename-input"
      autoFocus
      value={value}
      onFocus={(e) => {
        e.target.select();
      }}
      onClick={(e) => {
        e.stopPropagation();
      }}
      onChange={(e) => {
        setValue(e.target.value);
      }}
      onBlur={() => {
        finish(true);
      }}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') finish(false);
      }}
    />
  );
}
