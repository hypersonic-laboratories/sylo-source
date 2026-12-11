/**
 * The only app addresses `openApp` (./open-url.ts) hands to the system: an installed app's own scheme, each one a constant here and none from a
 * message, a block or a page. An app whose scheme is not confirmed is not listed and opens through its web address.
 */
export const CHATGPT_APP = "chatgpt://";
export const CLAUDE_APP = "claude://";
export const APP_ADDRESSES: readonly string[] = [CHATGPT_APP, CLAUDE_APP];
