import { currentCompletions } from '@codemirror/autocomplete';
import { activateHover, EditorView, runScopeHandlers } from '@codemirror/view';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeProject, makeRequest, variable } from '../../../../test/support/builders';
import { fieldText, setField } from '../../../../test/support/codemirror';
import { installFakeApi, resetStores } from '../../../../test/support/renderer';
import { minimalChange, SingleLineInput } from './SingleLineInput';

beforeEach(() => {
  installFakeApi();
  resetStores({
    projects: [
      makeProject({
        id: 'p1',
        variables: [variable('host', 'http://x')],
        items: [makeRequest({ id: 'r1', name: 'Create' })],
      }),
    ],
  });
});

type Props = Partial<Parameters<typeof SingleLineInput>[0]>;

function setup(initial: Props = {}) {
  const onChange = vi.fn<(value: string) => void>();
  const field = (props: Props) => (
    <SingleLineInput projectId="p1" value="" testId="f" onChange={onChange} {...props} />
  );
  const { rerender } = render(field(initial));
  const view = () => {
    const found = EditorView.findFromDOM(screen.getByTestId('f'));
    if (!found) throw new Error('no view');
    return found;
  };
  const press = (key: string, init: KeyboardEventInit = {}) => {
    let handled = false;
    act(() => {
      handled = runScopeHandlers(view(), new KeyboardEvent('keydown', { key, ...init }), 'editor');
    });
    return handled;
  };
  const update = (props: Props) => {
    rerender(field({ ...initial, ...props }));
  };
  return { onChange, view, press, update };
}

describe('minimalChange', () => {
  it.each([
    ['abc', 'abXc', { from: 2, to: 2, insert: 'X' }],
    ['aXb', 'ab', { from: 1, to: 2, insert: '' }],
    ['aa', 'aaa', { from: 2, to: 2, insert: 'a' }],
    ['abc', 'xyz', { from: 0, to: 3, insert: 'xyz' }],
    ['', 'a', { from: 0, to: 0, insert: 'a' }],
  ])('%s → %s', (from, to, change) => {
    expect(minimalChange(from, to)).toEqual(change);
  });
});

describe('SingleLineInput', () => {
  it('reports typing but not outside changes, and names the editable element', () => {
    const { onChange, update } = setup({ value: 'a', label: 'Value', placeholder: 'Hint' });
    const content = screen.getByRole('textbox', { name: 'Value' });
    expect(content).toBe(screen.getByTestId('f'));
    expect(content.getAttribute('aria-multiline')).toBe('false');
    setField('f', 'ab');
    expect(onChange).toHaveBeenLastCalledWith('ab');
    update({ value: '', placeholder: 'Other' });
    expect(fieldText('f')).toBe('');
    expect(content.getAttribute('aria-placeholder')).toBe('Other');
    expect(onChange).toHaveBeenCalledOnce();
  });

  it('joins pasted lines and keeps the spaces around the breaks', () => {
    const { view } = setup();
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { getData: () => 'Bearer one \r\n  two' } });
    act(() => {
      view().contentDOM.dispatchEvent(paste);
    });
    expect(fieldText('f')).toBe('Bearer one   two');
  });

  it('keeps the cursor and an open tag dialog on an outside change', () => {
    const { view, update } = setup({ value: 'one {{$uuid}} two' });
    fireEvent.click(screen.getByTestId('tag-chip'));
    act(() => {
      view().dispatch({ selection: { anchor: 15 } });
    });
    update({ value: 'number one {{$uuid}} two' });
    expect(view().state.selection.main.head).toBe(22);
    expect(screen.getByTestId('dynamic-editor')).toBeTruthy();
    update({ value: 'number one' });
    expect(screen.queryByTestId('dynamic-editor')).toBeNull();
  });

  it('undoes typing, but never brings back text from before an outside change', () => {
    const { press, update } = setup({ value: 'row one' });
    setField('f', 'row one!');
    expect(press('z', { ctrlKey: true })).toBe(true);
    expect(fieldText('f')).toBe('row one');
    setField('f', '');
    update({ value: '' });
    update({ value: 'row two' });
    press('z', { ctrlKey: true });
    expect(fieldText('f')).toBe('row two');
  });

  it('swallows Enter, and leaves Tab and Alt+arrows to the page', () => {
    const onEnter = vi.fn();
    const { press, update } = setup({ value: 'a' });
    expect(press('Enter')).toBe(true);
    expect(fieldText('f')).toBe('a');
    update({ value: 'a', onEnter });
    press('Enter');
    expect(onEnter).toHaveBeenCalledOnce();
    expect(press('Tab')).toBe(false);
    expect(press('ArrowUp', { altKey: true })).toBe(false);
    expect(press('ArrowDown', { altKey: true })).toBe(false);
  });

  it('keeps Enter for the dropdown while it opens, even right after typing', async () => {
    const onEnter = vi.fn();
    const { press, view } = setup({ onEnter });
    const type = (insert: string) => {
      act(() => {
        const { head } = view().state.selection.main;
        view().dispatch({
          changes: { from: head, insert },
          selection: { anchor: head + insert.length },
          userEvent: 'input.type',
        });
      });
    };
    type('x/{{uuid');
    press('Enter'); // The list has not opened yet.
    await expect.poll(() => currentCompletions(view().state).length).toBeGreaterThan(0);
    press('Enter'); // It has just opened, and still ignores Enter.
    expect(onEnter).not.toHaveBeenCalled();
    await expect
      .poll(() => {
        press('Enter');
        return fieldText('f');
      })
      .toBe('x/{{$uuid}}');
    onEnter.mockClear();
    type('/y');
    press('Enter');
    expect(onEnter).toHaveBeenCalledOnce();
  });

  it('shows a stored value with line breaks on one line and stays editable', () => {
    const { onChange } = setup({ value: 'a\r\nb' });
    expect(fieldText('f')).toBe('ab');
    expect(onChange).not.toHaveBeenCalled();
    setField('f', 'abc');
    expect(onChange).toHaveBeenLastCalledWith('abc');
  });
});

describe('SingleLineInput masked', () => {
  const send = (type: string) => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    const setData = vi.fn();
    Object.assign(event, { clipboardData: { setData, clearData: vi.fn() } });
    act(() => {
      screen.getByTestId('f').dispatchEvent(event);
    });
    return { blocked: event.defaultPrevented, setData };
  };
  const hover = (view: EditorView) => {
    act(() => {
      activateHover(view, 2, 1);
    });
    return screen.queryByTestId('variable-tooltip')?.textContent;
  };

  it('blocks copy, cut and dragging out, and shows nothing on hover, until shown', () => {
    const value = '{{my secret}} {{host}}';
    const { view, update, onChange } = setup({ value, masked: true });
    act(() => {
      view().focus();
      view().dispatch({ selection: { anchor: 0, head: value.length } });
    });
    for (const type of ['copy', 'cut', 'dragstart']) {
      const { blocked, setData } = send(type);
      expect([type, blocked]).toEqual([type, true]);
      expect(setData).not.toHaveBeenCalled();
    }
    expect(fieldText('f')).toBe(value);
    expect(onChange).not.toHaveBeenCalled();
    expect(hover(view())).toBeUndefined();

    update({ masked: false });
    expect(send('copy').setData).toHaveBeenCalledWith('text/plain', value);
    expect(hover(view())).toContain('{{my secret}} is not defined');
  });

  it('does not open the settings of a tag it hides', () => {
    const { update } = setup({ value: '{{$response path:secret}}', masked: true });
    fireEvent.click(screen.getByTestId('tag-chip'));
    expect(screen.queryByTestId('dynamic-editor')).toBeNull();
    update({ masked: false });
    fireEvent.click(screen.getByTestId('tag-chip'));
    expect(screen.getByTestId('dynamic-editor')).toBeTruthy();
  });

  it('does not copy or cut the whole line when nothing is selected', () => {
    setup({ value: 'keep' });
    expect(send('cut').setData).not.toHaveBeenCalled();
    expect(fieldText('f')).toBe('keep');
  });
});
