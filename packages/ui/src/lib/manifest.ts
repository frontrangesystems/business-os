/**
 * Package entry for @frontrangesystems/business-os-ui.
 *
 * Path constants used by @frontrangesystems/business-os-core to locate built UI
 * assets at runtime, plus browser helpers client modules call directly. Kept
 * free of node:* imports so this file typechecks under the UI's browser-only
 * tsconfig, and free of top-level browser access so importing it is safe anywhere.
 */

/** Relative path from this file (src/lib/manifest.ts) to the Vite dist dir. */
export const UI_DIST_REL = '../../dist';

/** Report a browser-side failure to the admin Logs page. See ./client-log. */
export { reportClientError, type ClientErrorReport } from './client-log';
