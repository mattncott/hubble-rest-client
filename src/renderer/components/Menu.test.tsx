import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Menu, type MenuItem } from './Menu';

function setup(position: { x?: number; y?: number } = { x: 10, y: 20 }) {
  const onClose = vi.fn();
  const items: MenuItem[] = [
    { label: 'Rename', shortcut: 'F2', testId: 'm-rename', onSelect: vi.fn() },
    { label: 'Duplicate', testId: 'm-dup', onSelect: vi.fn() },
    { label: 'Delete', danger: true, testId: 'm-delete', onSelect: vi.fn() },
  ];
  render(
    <div>
      <button data-testid="outside">outside</button>
      <Menu items={items} label="Actions" onClose={onClose} {...position} />
    </div>,
  );
  return { onClose, items };
}

describe('Menu', () => {
  it('focuses the first item and shows shortcuts and danger styling', () => {
    setup();
    expect(document.activeElement).toBe(screen.getByTestId('m-rename'));
    expect(screen.getByText('F2').tagName).toBe('KBD');
    expect(screen.getByTestId('m-delete').className).toContain('danger');
    expect(screen.getByRole('menu', { name: 'Actions' }).style.left).toBe('10px');
  });

  it('anchors below its parent when no position is given', () => {
    setup({});
    expect(screen.getByRole('menu').className).toContain('menu-anchored');
  });

  it('moves focus with the arrow keys, wrapping around', () => {
    setup();
    const menu = screen.getByRole('menu');
    fireEvent.keyDown(menu, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getByTestId('m-delete'));
    fireEvent.keyDown(menu, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getByTestId('m-rename'));
    fireEvent.keyDown(menu, { key: 'a' });
    expect(document.activeElement).toBe(screen.getByTestId('m-rename'));
  });

  it('closes on Escape, an outside click and window blur, but not an inside click', () => {
    const { onClose } = setup();
    fireEvent.mouseDown(screen.getByTestId('m-dup'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    fireEvent.mouseDown(screen.getByTestId('outside'));
    fireEvent.blur(window);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('selecting an item closes the menu and runs it', () => {
    const { onClose, items } = setup();
    fireEvent.click(screen.getByTestId('m-dup'));
    expect(onClose).toHaveBeenCalled();
    expect(items[1]?.onSelect).toHaveBeenCalled();
  });
});
