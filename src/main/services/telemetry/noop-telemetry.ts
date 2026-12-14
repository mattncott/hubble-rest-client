import type { TelemetryService } from './types';

/** v1 ships no telemetry backend: every call is a no-op. */
export class NoopTelemetry implements TelemetryService {
  track(): void {
    // Intentionally empty.
  }

  setEnabled(): void {
    // Intentionally empty.
  }
}
