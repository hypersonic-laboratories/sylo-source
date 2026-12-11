/** English's compiled catalog: every area (lingui.config.ts) merged, a message used in two areas being the same line in both. ./catalogs.ts brings it in. */
import type { Messages } from "@lingui/core";

import { messages as chat } from "../locales/en/chat";
import { messages as core } from "../locales/en/core";
import { messages as mepedia } from "../locales/en/mepedia";
import { messages as music } from "../locales/en/music";
import { messages as people } from "../locales/en/people";
import { messages as settings } from "../locales/en/settings";

export const messages: Messages = { ...chat, ...mepedia, ...settings, ...people, ...music, ...core };
