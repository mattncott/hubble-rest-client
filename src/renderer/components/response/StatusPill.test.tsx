import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { StatusPill } from './StatusPill';

describe('StatusPill', () => {
  it('shows the code and text, coloured by class', () => {
    render(<StatusPill status={404} statusText="Not Found" />);
    const pill = screen.getByTestId('status-pill');
    expect(pill.textContent).toBe('404 Not Found');
    expect(pill.className).toContain('status-4xx');
  });

  it('shows Error with the message as a tooltip for network failures', () => {
    render(<StatusPill status={0} statusText="" error="connect ECONNREFUSED" />);
    const pill = screen.getByTestId('status-pill');
    expect(pill.textContent).toBe('Error');
    expect(pill.title).toBe('connect ECONNREFUSED');
    expect(pill.className).toContain('status-error');
  });

  it('trims a missing status text', () => {
    render(<StatusPill status={204} statusText="" />);
    expect(screen.getByTestId('status-pill').textContent).toBe('204');
  });
});
