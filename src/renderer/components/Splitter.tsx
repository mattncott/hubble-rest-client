import type { KeyboardEvent, PointerEvent } from 'react';

interface SplitterProps {
  orientation: 'vertical' | 'horizontal';
  /** Called with the pointer delta in px while dragging. */
  onDrag: (delta: number) => void;
  /** Called once when the drag (or keyboard resize) ends, to persist the size. */
  onCommit: () => void;
  label: string;
  testId: string;
}

/** Draggable divider. Also resizable with arrow keys when focused. */
export function Splitter({ orientation, onDrag, onCommit, label, testId }: SplitterProps) {
  const vertical = orientation === 'vertical';

  const onPointerDown = (e: PointerEvent<HTMLDivElement>): void => {
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    let last = vertical ? e.clientX : e.clientY;
    const move = (ev: globalThis.PointerEvent): void => {
      const pos = vertical ? ev.clientX : ev.clientY;
      onDrag(pos - last);
      last = pos;
    };
    const up = (): void => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', up);
      onCommit();
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', up);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    const keys = vertical ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    const index = keys.indexOf(e.key);
    if (index === -1) return;
    e.preventDefault();
    onDrag(index === 0 ? -16 : 16);
    // Commit after React has applied the resize.
    setTimeout(onCommit, 0);
  };

  return (
    <div
      className={`splitter splitter-${orientation}`}
      role="separator"
      aria-orientation={orientation}
      aria-label={label}
      tabIndex={0}
      data-testid={testId}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}
