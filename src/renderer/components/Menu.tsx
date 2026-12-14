import { useEffect, useRef } from 'react';

export interface MenuItem {
  label: string;
  onSelect: () => void;
  shortcut?: string;
  danger?: boolean;
  testId: string;
}

interface MenuProps {
  items: MenuItem[];
  /** Viewport position of the top-left corner. Omit both to anchor below the (positioned) parent. */
  x?: number;
  y?: number;
  onClose: () => void;
  label: string;
}

/** Floating menu (context menu and the explorer + menu). Arrow keys move, Escape closes. */
export function Menu({ items, x, y, onClose, label }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    ref.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const close = (e: MouseEvent): void => {
      if (!ref.current?.contains(e.target as Node)) onClose();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('blur', onClose);
    };
  }, [onClose]);

  const move = (step: number): void => {
    const buttons = [...(ref.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const index = buttons.indexOf(document.activeElement as HTMLElement);
    buttons[(index + step + buttons.length) % buttons.length]?.focus();
  };

  return (
    <div
      ref={ref}
      className={`menu${x === undefined || y === undefined ? ' menu-anchored' : ''}`}
      role="menu"
      aria-label={label}
      style={
        x === undefined || y === undefined
          ? undefined
          : {
              left: Math.min(x, window.innerWidth - 220),
              top: Math.min(y, window.innerHeight - items.length * 30 - 12),
            }
      }
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') move(1);
        else if (e.key === 'ArrowUp') move(-1);
        else if (e.key === 'Escape') onClose();
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      {items.map((item) => (
        <button
          key={item.testId}
          role="menuitem"
          className={`menu-item${item.danger ? ' danger' : ''}`}
          data-testid={item.testId}
          onClick={() => {
            onClose();
            item.onSelect();
          }}
        >
          <span>{item.label}</span>
          {item.shortcut && <kbd>{item.shortcut}</kbd>}
        </button>
      ))}
    </div>
  );
}
