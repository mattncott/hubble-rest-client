import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MethodBadge } from './MethodBadge';

describe('MethodBadge', () => {
  it.each([
    ['get', false, 'GET', 'method-get'],
    ['DELETE', true, 'DEL', 'method-delete'],
    ['PATCH', true, 'PTCH', 'method-patch'],
    ['OPTIONS', true, 'OPT', 'method-options'],
    ['POST', true, 'POST', 'method-post'],
    ['propfind', true, 'PROP', 'method-custom'],
    ['purge', false, 'PURGE', 'method-custom'],
  ])('%s (short=%s) shows %s in class %s', (method, short, label, cls) => {
    render(<MethodBadge method={method} short={short} />);
    const badge = screen.getByText(label);
    expect(badge.className).toContain(cls);
    expect(badge.title).toBe(method.toUpperCase());
  });
});
