// The models one computer's Claude Code offers (client protocol, rule 1044, minor 227): `remote_models` asks a linked computer, `remote_model_list` answers
// with what its program lists, and `remote_start` takes any name from that list.

/** The minor that added `remote_models` and `remote_model_list` (rule 1044). It is the minor `PROTOCOL_MINOR`, `SESSION_MINOR` and the server's speak. */
export const REMOTE_MODELS_MINOR = 227;

export const REMOTE_MODELS_CLIENT_TYPES = ["remote_models"] as const;
export const REMOTE_MODELS_SERVER_TYPES = ["remote_model_list"] as const;

/** The most models a `remote_model_list` holds (rule 1044). */
export const MAX_REMOTE_MODELS = 20;
/** The longest model name a run starts with, in characters (rule 1044). */
export const MAX_MODEL_VALUE = 64;
/** The longest name and description a listed model shows, in code points (rule 1044). */
export const MAX_MODEL_NAME = 60;
export const MAX_MODEL_DESCRIPTION = 200;
/**
 * A model as Claude Code names one to `--model` (rule 1044): a letter or digit first, then letters, digits and `. _ - / : [ ]`, so an alias (`opus`), one with a
 * context size (`opus[1m]`), a full name (`claude-opus-5-5`) and a gateway's (`anthropic/claude-sonnet-4`) all read the same. `default` is a listed name and means
 * no `--model`, the program's own pick; a client never starts a run with it.
 */
export const MODEL_VALUE = /^[A-Za-z0-9][A-Za-z0-9._\-/:[\]]*$/;
