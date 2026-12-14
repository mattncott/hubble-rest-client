import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Splitter } from './Splitter';

beforeEach(() => {
  // jsdom has no pointer capture.
  HTMLElement.prototype.setPointerCapture = vi.fn();
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup(orientation: 'vertical' | 'horizontal') {
  const onDrag = vi.fn();
  const onCommit = vi.fn();
  render(
    <Splitter
      orientation={orientation}
      onDrag={onDrag}
      onCommit={onCommit}
      label="Resize"
      testId="s"
    />,
  );
  return { onDrag, onCommit, el: screen.getByTestId('s') };
}

describe('Splitter', () => {
  it('reports pointer deltas along its axis and commits on release', () => {
    const { onDrag, onCommit, el } = setup('vertical');
    expect(el.getAttribute('aria-orientation')).toBe('vertical');
    fireEvent.pointerDown(el, { clientX: 100, clientY: 5, pointerId: 1 });
    fireEvent.pointerMove(el, { clientX: 110, clientY: 50 });
    fireEvent.pointerMove(el, { clientX: 105, clientY: 50 });
    fireEvent.pointerUp(el);
    fireEvent.pointerMove(el, { clientX: 200 });
    expect(onDrag.mock.calls).toEqual([[10], [-5]]);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it('uses the Y axis when horizontal', () => {
    const { onDrag, el } = setup('horizontal');
    fireEvent.pointerDown(el, { clientX: 0, clientY: 10 });
    fireEvent.pointerMove(el, { clientX: 99, clientY: 30 });
    expect(onDrag).toHaveBeenCalledWith(20);
  });

  it('resizes with arrow keys for its orientation and commits afterwards', () => {
    const { onDrag, onCommit, el } = setup('vertical');
    fireEvent.keyDown(el, { key: 'ArrowLeft' });
    fireEvent.keyDown(el, { key: 'ArrowRight' });
    fireEvent.keyDown(el, { key: 'ArrowUp' });
    expect(onDrag.mock.calls).toEqual([[-16], [16]]);
    expect(onCommit).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it('horizontal splitters use up and down', () => {
    const { onDrag, el } = setup('horizontal');
    fireEvent.keyDown(el, { key: 'ArrowDown' });
    fireEvent.keyDown(el, { key: 'ArrowLeft' });
    expect(onDrag.mock.calls).toEqual([[16]]);
  });
});
