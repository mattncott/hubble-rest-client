import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { makeRequest } from '../../../../test/support/builders';
import type { RequestDefinition } from '../../../shared/models';
import { AuthEditor } from './AuthEditor';

type Updater = (r: RequestDefinition) => RequestDefinition;

function setup(request: RequestDefinition) {
  const onChange = vi.fn<(fn: Updater) => void>();
  render(<AuthEditor request={request} onChange={onChange} />);
  /** Applies the last update to `target` (defaults to the rendered request). */
  return (target: RequestDefinition = request) => onChange.mock.lastCall?.[0](target);
}

describe('AuthEditor', () => {
  it('switches between none and bearer', () => {
    const none = makeRequest();
    const apply = setup(none);
    expect(screen.getByText('This request does not use authentication.')).toBeTruthy();
    fireEvent.change(screen.getByTestId('auth-type'), { target: { value: 'bearer' } });
    expect(apply()?.auth).toEqual({ type: 'bearer', token: '', prefix: 'Bearer' });
    fireEvent.change(screen.getByTestId('auth-type'), { target: { value: 'none' } });
    expect(apply()?.auth).toEqual({ type: 'none' });
  });

  it('edits the token and prefix', () => {
    const bearer = makeRequest({ auth: { type: 'bearer', token: 'abc' } });
    const apply = setup(bearer);
    expect(screen.getByTestId('auth-prefix')).toHaveProperty('value', 'Bearer');
    fireEvent.change(screen.getByTestId('auth-token'), { target: { value: '{{token}}' } });
    expect(apply()?.auth).toEqual({ type: 'bearer', token: '{{token}}' });
    fireEvent.change(screen.getByTestId('auth-prefix'), { target: { value: 'Token' } });
    expect(apply()?.auth).toEqual({ type: 'bearer', token: 'abc', prefix: 'Token' });
  });

  it('leaves the request alone if auth changed to none before the edit applies', () => {
    const apply = setup(makeRequest({ auth: { type: 'bearer', token: 'abc' } }));
    const none = makeRequest();
    fireEvent.change(screen.getByTestId('auth-token'), { target: { value: 'x' } });
    expect(apply(none)).toBe(none);
    fireEvent.change(screen.getByTestId('auth-prefix'), { target: { value: 'y' } });
    expect(apply(none)).toBe(none);
  });

  it('hides the token until shown', () => {
    setup(makeRequest({ auth: { type: 'bearer', token: 'abc' } }));
    expect(screen.getByTestId('auth-token')).toHaveProperty('type', 'password');
    fireEvent.click(screen.getByTestId('auth-token-toggle'));
    expect(screen.getByTestId('auth-token')).toHaveProperty('type', 'text');
    expect(screen.getByTestId('auth-token-toggle').textContent).toBe('Hide');
  });
});
