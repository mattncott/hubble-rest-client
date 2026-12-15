import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { resetStores } from '../../../test/support/renderer';
import { useUi } from '../stores/ui-store';
import { ActivityBar } from './ActivityBar';

beforeEach(() => {
  resetStores();
});

describe('ActivityBar', () => {
  it('opens each area and highlights the active one', () => {
    render(<ActivityBar />);
    expect(screen.getByTestId('activity-workspace').className).toContain('active');

    fireEvent.click(screen.getByTestId('activity-environments'));
    expect(useUi.getState().modal).toEqual({ kind: 'environments' });
    expect(screen.getByTestId('activity-environments').className).toContain('active');

    fireEvent.click(screen.getByTestId('activity-import-export'));
    expect(useUi.getState().modal).toEqual({ kind: 'import' });
    expect(screen.getByTestId('activity-import-export').className).toContain('active');
    act(() => {
      useUi.getState().openModal({ kind: 'export' });
    });
    expect(screen.getByTestId('activity-import-export').className).toContain('active');

    fireEvent.click(screen.getByTestId('activity-cookies'));
    expect(useUi.getState().modal).toEqual({ kind: 'cookies' });
    expect(screen.getByTestId('activity-cookies').className).toContain('active');

    fireEvent.click(screen.getByTestId('activity-settings'));
    expect(screen.getByTestId('activity-settings').className).toContain('active');

    fireEvent.click(screen.getByTestId('activity-workspace'));
    expect(useUi.getState().modal).toBeNull();
  });
});
