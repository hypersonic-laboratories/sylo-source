/**
 * Download your data in the sample-data build (Data controls, through ./data/sample-download): the
 * preview's sample data, as plain JSON, and the page says so. A build with a backend packs the whole
 * account on the device instead (src/core/export, ./data/live-download).
 *
 *   const how = await downloadData();   // 'downloaded' (the web) · 'shared' · 'dismissed' (the phone)
 *
 * Secret hygiene: the Vault goes as labels only (the site, the masked account, a card's
 * brand, last four and expiry), never a password, a number or a code; a connection as its label,
 * never a token. Nothing here is logged.
 *
 * The web downloads a real `.json` file; the phone opens the share sheet with the file itself
 * (ui/shareFile.ts, as Mepedia's export does), so it can go to Files, Drive or Mail.
 */

import { t } from "@lingui/core/macro";
import { Platform } from "react-native";
import { useChat } from "@/features/chat/store";
import { useMepedia } from "@/features/mepedia/store";
import { useConnectors } from "@/features/onboarding/connect/connectors";
import { useWays } from "@/features/sylo/ways";
import { useThings } from "@/features/things/store";
import { useVault } from "@/features/vault/store";
import { useOnboarding } from "@/state/onboarding";
import { shareFile, utf8Bytes } from "@/ui/shareFile";
import { useChannels } from "./messaging";
import type { DataExport } from "./types";
import { VERSION } from "./words";

/** "sylo-export-2026-10-05.json" */
export function exportFileName(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `sylo-export-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

/** The file's text: what the pod holds, labels only. */
export function exportText(now = Date.now()): string {
  const me = useOnboarding.getState();
  const manifest: DataExport = {
    format: "sylo-export-1",
    createdAt: now,
    contents: ["memory", "conversations", "things", "ways", "vault-labels", "connections", "settings"],
    encrypted: false,
  };
  const file = {
    ...manifest,
    note: t`A preview of Sylo: this file holds the sample data, and it isn’t encrypted yet.`,
    app: { version: VERSION, platform: Platform.OS },
    settings: { name: me.agentName, autonomy: me.autonomy },
    memory: useMepedia.getState().pages,
    conversation: useChat.getState().items,
    things: useThings.getState().things,
    ways: useWays.getState().ways,
    vault: {
      logins: useVault.getState().logins.map(({ id, site, account, savedAt, lastUsed }) => ({ id, site, account, savedAt, lastUsed })),
      cards: useVault
        .getState()
        .cards.map(({ id, brand, last4, expires, nickname, savedAt, lastUsed }) => ({ id, brand, last4, expires, nickname, savedAt, lastUsed })),
    },
    connections: {
      email: Object.values(useConnectors.getState().connections).map((c) => ({
        provider: c?.provider,
        account: c?.account,
        levels: c?.levels,
        connectedAt: c?.connectedAt,
      })),
      messaging: Object.values(useChannels.getState().links),
    },
  };
  // a picture's `file` is a bundled image in this build (a module reference, not the picture): it
  // says what it was instead
  return JSON.stringify(file, (k, v: unknown) => (k === "file" ? "A picture from memory (in the real export, the image itself)" : v), 2);
}

export type ExportResult = "downloaded" | "shared" | "dismissed";

export async function downloadData(): Promise<ExportResult> {
  const text = exportText();
  const name = exportFileName();
  if (Platform.OS !== "web") return shareFile({ name, mime: "application/json", bytes: utf8Bytes(text) }, name);
  const doc = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(doc);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return "downloaded";
}
