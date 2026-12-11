import { t } from "@lingui/core/macro";

import { podAppById } from "@/apps/registry";
import type { AppId } from "@/nav/apps";
import { appSpec } from "@/nav/tabs";

/** An app's name where it is listed: Main chat for the chat tab, a pod app's own name, else the tab's own word. */
export const appLabel = (id: AppId): string => (id === "chat" ? t`Main chat` : (podAppById(id)?.name ?? appSpec(id).label));
