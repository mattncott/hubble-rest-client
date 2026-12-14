export const APP_NAME = 'Hubble Rest Client';

/** Response bodies larger than this are truncated for display (architecture.md §5). */
export const MAX_RESPONSE_BYTES = 50 * 1024 * 1024;

/** Largest import file accepted over IPC. */
export const MAX_IMPORT_BYTES = 100 * 1024 * 1024;

/** Largest binary body the renderer may hand back for *Save to file*. */
export const MAX_SAVE_BODY_BYTES = MAX_RESPONSE_BYTES;

/** Env var that redirects `userData` (tests, E2E, screenshots). */
export const USER_DATA_DIR_ENV = 'HUBBLE_USER_DATA_DIR';

/** Variables can reference variables up to this depth (cycle guard). */
export const MAX_VARIABLE_DEPTH = 10;

export const AUTOSAVE_DELAY_MS = 500;
export const TOAST_DURATION_MS = 5000;

/** Ids are UUIDs in practice; anything outside this alphabet is re-assigned on import. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

/** An HTTP method is an RFC 9110 token, which also allows custom verbs. */
export const METHOD_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;
