/** Spanish's compiled catalog: every area (lingui.config.ts) merged, a message used in two areas being the same line in both. ./catalogs.ts brings it in. */
import type { Messages } from "@lingui/core";

import { messages as chat } from "../locales/es/chat";
import { messages as core } from "../locales/es/core";
import { messages as mepedia } from "../locales/es/mepedia";
import { messages as music } from "../locales/es/music";
import { messages as people } from "../locales/es/people";
import { messages as settings } from "../locales/es/settings";

export const messages: Messages = { ...chat, ...mepedia, ...settings, ...people, ...music, ...core };
