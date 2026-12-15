import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetStores } from '../../../test/support/renderer';
import { useUi } from '../stores/ui-store';
import { TitleBar } from './TitleBar';

beforeEach(() => {
  resetStores();
});

describe('TitleBar', () => {
  it('shows the active project and opens quick search', () => {
    render(<TitleBar projectName="Shop" />);
    expect(screen.getByText('/ Shop')).toBeTruthy();
    fireEvent.click(screen.getByTestId('open-quick-search'));
    expect(useUi.getState().modal).toEqual({ kind: 'quick-search' });
  });

  it('shows the app icon file as its logo', () => {
    render(<TitleBar projectName={undefined} />);
    expect(screen.getByTestId('app-logo').getAttribute('src')).toMatch(/icon\.png/);
  });

  it('omits the project when none is active', () => {
    render(<TitleBar projectName={undefined} />);
    expect(screen.queryByText(/^\//)).toBeNull();
  });
});
