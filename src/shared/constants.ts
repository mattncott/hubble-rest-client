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

/** From-response variables may send source requests nested at most this deep. */
export const MAX_SOURCE_DEPTH = 5;

export const AUTOSAVE_DELAY_MS = 500;
export const TOAST_DURATION_MS = 5000;

/** Ids are UUIDs in practice; anything outside this alphabet is re-assigned on import. */
export const ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

/** An HTTP method is an RFC 9110 token, which also allows custom verbs. */
export const METHOD_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** Responses kept per request in the response history. */
export const MAX_HISTORY_ENTRIES = 20;

/** Bodies stored in the response history are cut at this size. */
export const MAX_HISTORY_BODY_BYTES = 1024 * 1024;

/** Most expanded explorer rows remembered across launches (Settings.expandedIds). */
export const MAX_EXPANDED_IDS = 5000;

/** Most recent dialog-picked files main remembers (Settings.pickedFiles). */
export const MAX_PICKED_FILES = 500;

/** An authorization-code login is abandoned after this long. */
export const OAUTH_TIMEOUT_MS = 5 * 60 * 1000;

/** Shown in place of a secret value. */
export const SECRET_MASK = '••••••••';
