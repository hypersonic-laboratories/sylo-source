// Where a computer keeps Sylo's own state in the person's home, in one file of its own: the device host's Rust reads it (host-core's `own_config`
// holds its constants equal to these with a test), so a change to a folder here is seen by the desktop jobs and by nothing else in the box's
// protocol. The host fences every one of these off from the programs it runs, so the code that writes there names its folder from here and
// cannot move it out from under the fence.

/**
 * Sylo's own state in a computer's home (rules 192 and 194), as a path below it: the folder of the keys kept with `sylo browser keep`
 * (`secrets`, one file per name) and of the programs `sylo-mcp` registers (`mcp.json`). The device host on a Mac fences this same folder, and
 * every other of its own names (`sylo-<tool>`), off from the programs it runs (host-core's `own_config`, held equal to this by a test of its
 * own), so that a run which asks nothing cannot read a key from it.
 */
export const SYLO_CONFIG_FOLDER = ".config/sylo";
export const KEPT_KEYS_FOLDER = `${SYLO_CONFIG_FOLDER}/secrets`;
export const MCP_REGISTRY_FILE = `${SYLO_CONFIG_FOLDER}/mcp.json`;

/**
 * The maintainers' folder in the home (`~/.sylo`): the dev tokens, the dev sign-in keys, the sessions, the debug-trace key, the dev and lab
 * devices' keys in the clear and the GlitchTip token (the `chat` tools' files, one name each).
 */
export const MAINTAINER_STATE_FOLDER = ".sylo";

/** The folder of the real-Vault run's pacer and lock (`pnpm vault-real`), below the home. */
export const VAULT_REAL_STATE_FOLDER = ".local/state/sylo-vault-real";
