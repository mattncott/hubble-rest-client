export type TelemetryProps = Record<string, string | number | boolean>;

/** Telemetry seam (architecture.md §8). Never pass URLs, bodies or other user content. */
export interface TelemetryService {
  track(event: string, props?: TelemetryProps): void;
  setEnabled(enabled: boolean): void;
}
