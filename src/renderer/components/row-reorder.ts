import { useState, type DragEvent, type KeyboardEvent } from 'react';

export function moveRow<T>(rows: T[], from: number, to: number): T[] {
  const next = [...rows];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/**
 * Reordering for table rows: drag the handle onto another row, or press Alt+ArrowUp /
 * Alt+ArrowDown in a row (focus follows the row). The trailing blank row never moves.
 */
export function useRowReorder<T>(rows: T[], onChange: (rows: T[]) => void, onMove?: () => void) {
  const [dragging, setDragging] = useState<number | null>(null);

  const move = (from: number, to: number): boolean => {
    if (from === to || to < 0 || to >= rows.length || from >= rows.length) return false;
    onChange(moveRow(rows, from, to));
    onMove?.();
    return true;
  };

  return {
    handleProps: (index: number) => ({
      draggable: true,
      onDragStart: (e: DragEvent) => {
        e.dataTransfer.effectAllowed = 'move';
        // Not text/plain: dropping a row on a text field must not type its index there.
        e.dataTransfer.setData('application/x-hubble-row', String(index));
        setDragging(index);
      },
      onDragEnd: () => {
        setDragging(null);
      },
    }),
    rowProps: (index: number) => ({
      onDragOver: (e: DragEvent) => {
        if (dragging !== null && index < rows.length) e.preventDefault();
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        if (dragging !== null) move(dragging, index);
        setDragging(null);
      },
      onKeyDown: (e: KeyboardEvent<HTMLTableRowElement>) => {
        // React events also bubble here from a dialog a cell opened.
        if (!e.currentTarget.contains(e.target as Node)) return;
        if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
        e.preventDefault();
        const to = index + (e.key === 'ArrowUp' ? -1 : 1);
        const cell = (e.target as HTMLElement).closest('td');
        const body = e.currentTarget.parentElement as HTMLTableSectionElement | null;
        if (!move(index, to) || !cell) return;
        // Rows are keyed by index: move focus to the same cell of the row's new position.
        setTimeout(() => {
          body?.rows[to]?.cells[cell.cellIndex]
            ?.querySelector<HTMLElement>('.cm-content, input, button, select')
            ?.focus();
        }, 0);
      },
    }),
  };
}
