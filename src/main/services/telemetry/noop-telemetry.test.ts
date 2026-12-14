import { describe, expect, it } from 'vitest';
import { NoopTelemetry } from './noop-telemetry';

describe('NoopTelemetry', () => {
  it('accepts calls and does nothing', () => {
    const telemetry = new NoopTelemetry();
    expect(() => {
      telemetry.track();
      telemetry.setEnabled();
    }).not.toThrow();
  });
});
