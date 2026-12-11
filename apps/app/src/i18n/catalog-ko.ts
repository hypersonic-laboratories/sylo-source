/** Korean's compiled catalog: every area (lingui.config.ts) merged, a message used in two areas being the same line in both. ./catalogs.ts brings it in. */
import type { Messages } from "@lingui/core";

import { messages as chat } from "../locales/ko/chat";
import { messages as core } from "../locales/ko/core";
import { messages as mepedia } from "../locales/ko/mepedia";
import { messages as music } from "../locales/ko/music";
import { messages as people } from "../locales/ko/people";
import { messages as settings } from "../locales/ko/settings";

export const messages: Messages = { ...chat, ...mepedia, ...settings, ...people, ...music, ...core };
