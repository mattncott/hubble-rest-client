import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Modal } from './Modal';

describe('Modal', () => {
  it('focuses the first field and restores focus when closed', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const { unmount } = render(
      <Modal title="Edit" onClose={vi.fn()} testId="m" footer={<button>Save</button>} wide>
        <input data-testid="field" />
      </Modal>,
    );
    expect(document.activeElement).toBe(screen.getByTestId('field'));
    expect(screen.getByRole('dialog', { name: 'Edit' }).className).toContain('modal-wide');
    expect(screen.getByText('Save')).toBeTruthy();
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('focuses the dialog itself when it has no fields', () => {
    render(
      <Modal title="Info" onClose={vi.fn()} testId="m">
        <p>Text</p>
      </Modal>,
    );
    expect(document.activeElement).toBe(screen.getByTestId('m'));
    expect(document.querySelector('footer')).toBeNull();
  });

  it('skips disabled controls, so Escape still reaches the dialog', () => {
    const onClose = vi.fn();
    render(
      <Modal title="T" onClose={onClose} testId="m" footer={<button disabled>Clear all</button>}>
        <p>Loading…</p>
      </Modal>,
    );
    expect(document.activeElement).toBe(screen.getByTestId('m'));
    fireEvent.keyDown(screen.getByTestId('m'), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('closes on Escape, the close button and a backdrop click, but not a click inside', () => {
    const onClose = vi.fn();
    render(
      <Modal title="T" onClose={onClose} testId="m">
        <p>Body</p>
      </Modal>,
    );
    fireEvent.mouseDown(screen.getByText('Body'));
    fireEvent.keyDown(screen.getByTestId('m'), { key: 'Enter' });
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(screen.getByTestId('m'), { key: 'Escape' });
    fireEvent.click(screen.getByTestId('m-close'));
    const backdrop = screen.getByTestId('m').parentElement;
    if (!backdrop) throw new Error('Modal has no backdrop');
    fireEvent.mouseDown(backdrop);
    expect(onClose).toHaveBeenCalledTimes(3);
  });
});
