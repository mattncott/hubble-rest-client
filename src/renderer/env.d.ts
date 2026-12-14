import type { HubbleApi } from '../shared/ipc-contract';

declare global {
  interface Window {
    /** Exposed by the preload bridge. Access it through `api()` in `api.ts` only. */
    hubble: HubbleApi;
  }
}
