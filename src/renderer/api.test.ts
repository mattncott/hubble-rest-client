import { describe, expect, it } from 'vitest';
import { errorText } from './api';

describe('errorText', () => {
  it("drops Electron's remote-method prefix", () => {
    expect(errorText(new Error("Error invoking remote method 'io:import': Error: disk full"))).toBe(
      'disk full',
    );
    expect(errorText(new Error("Error invoking remote method 'x': boom"))).toBe('boom');
  });

  it('keeps other messages and stringifies non-errors', () => {
    expect(errorText(new Error('plain'))).toBe('plain');
    expect(errorText('text')).toBe('text');
  });
});
