/**
 * The files of the scripted host's one folder worth opening (`~/Developer/sylo-cloud`), for renders and tests: what a link in a reply opens. The scripted host
 * answers `file` as the real one does for the cases a person meets (a file of the folder, one outside it, a key or secret, one that is not there) and
 * cuts every file into the parts the wire carries.
 */
import { encodeBase64url } from "@sylo/protocol/base64url";
import { REMOTE_FILE_PART_BYTES } from "@sylo/protocol/client/remote-files";

import type { FilePart, ListedEntry, Listing } from "./source";

export const FILES_FOLDER = "~/Developer/sylo-cloud";

const text = (s: string): Uint8Array => new TextEncoder().encode(s);
const fromBase64 = (s: string): Uint8Array => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const SYNC_FIX = `# Sync fix: replayed queue rows

A crash between a send and its clear replayed the same row on the next launch. The fix marks the row sent in the same transaction as the receipt.

## What changed

- \`flushQueue\` now writes the receipt and the clear together
- A row that already has a receipt is skipped, never sent twice
- The replay test kills the process between the two steps

## Latency

| Step | Before | After |
| --- | --- | --- |
| Flush 100 rows | 410 ms | 380 ms |
| Recover after a crash | replays | skips |

## Check it

\`\`\`ts
await flushQueue(db, send);
expect(await db.pending()).toHaveLength(0);
\`\`\`

The test plan is in [test-plan.pdf](test-plan.pdf).
`;

const QUEUE_TS = `import type { Db, Send } from "./db";

/** Sends every pending row, once: the receipt and the clear are one transaction, so a crash between them replays nothing. */
export async function flushQueue(db: Db, send: Send): Promise<number> {
  const rows = await db.pending();
  let sent = 0;
  for (const row of rows) {
    if (row.receipt !== undefined) continue;
    const receipt = await send(row);
    await db.transaction(async (tx) => {
      await tx.receipt(row.id, receipt);
      await tx.clear(row.id);
    });
    sent += 1;
  }
  return sent;
}
`;

/** A file that is several parts long: lines of generated code. */
const bigLines = (): string => `${Array.from({ length: 900 }, (_, i) => `export const row${i} = { id: ${i}, label: "row ${i}", sent: false };`).join("\n")}\n`;

const CHART_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAWgAAADcCAIAAADSq6xVAAAEkUlEQVR42u3XwQmFMBBF0SkqtYip2A7cZ2cHAVfWMAthogduA+//zAFjzluSUoWfQBI4JIFDEjgkgUNaqXb0goFDAgc4JHCAAxwCBzjAIYEDHBI4wCGBAxwSOMABDoEDHOCQwAEOCRzgkMABDgkc4JDAAQ5wSOAAhwQOcEjgAIcEDnBI4AAHOCRwgEMCBzgkcIBDAgc4JHCAAxwCBzjAUah9OwvmfwEHOMABDnCAAxzgAAc4wAEOcIBD4AAHOMABDnCAAxzgAAc4wAEOcIADHOAABzjAIXCAAxzgAAc4wAEOcIADHOAABzjAAQ5wgAMc4BA4wAEOgQMc4AAHOMABDnCAAxzgAAc4wAEOcAgc4ACHwAEOcIADHAIHOMABDnCAAxzgAAc4wAEOcIBD4AAHOMABDnCAAxzgAAc4wAEOcIADHOAABzjAIXCAAxzgAAc4wAEOcIADHOAABzjAAQ5wgAMc4BA4wAEOgQMc4AAHOMABDnCAAxzgAAc4wAEOcDgzcIADHOCwCBzgAAc4BA5wgAMc4AAHOMABDnCAAxzgAAc4wAEOcIADHOAABzjAAQ5wgAMc4AAHOMABDnCAAxzgAAc4wAEOcIADHOAABzjAAQ5wgAMc4AAHOMABDnCAAxzgAAc4wAEOcIADHOAABzjAAQ5wgAMc4HBm4AAHOMBhETjAAQ5wCBzgAAc4wAEOcIADHOAABzjAAQ5wgAMc4AAHOMABDnCAAxzgAAc4LHprETjA4cwsAgc4nJlF4ACHM7MIHOAAh0XgAAc4nBk4wAEOZ2YROMDhzCwCBzicmUXgAAc4LAIHOMDhzMABDnA4M4vAAQ5nZhE4wOHMLAIHODxKi8ABDnBYBA5wgMOZWQQOcDgzi8ABDmdmETjA4cwsAgc4wGEROMABDmcGDnCAw5lZBA5wODOLwAEOZ2YROMABDovAAQ5wODNwgAMczswicIDDmVkEDnA4M4vAAQ5wWAQOcIDDmYEDHOBwZhaBAxzOzCJwgMOZWQQOcHiUFoEDHOCwCBzgAIczswgc4HBmFoEDHM7MInCAw5lZBA5wgMMicIADHM4MHOAAhzOzCBzgcGYWgQMczswicIADHBaBAxzgcGbgAAc4nJlF4ACHM7MIHOBwZhaBAxzgsAgc4ACHMwMHOMDhzCwCBzicmUXgAIczswgc4PAoLQIHOMBhETjAAQ5nZhE4wOHMLAIHOJyZReAAhzOzCBzgAIdF4AAHOJwZOMABDmdmETjA4cwsAgc4nJlF4AAHOCwCBzjA4czAAQ5wODOLwAEOZ2YROMDhzCwCBzg8SovAAQ5wODNwgAMczswicIDDmVkEDnA4M4vAAQ5nZhE4wAEOi8ABDnA4M4vAAQ5nZhE4wOHMLAIHOJyZReAABzgsAgc4wOHMwAEOcDgzi8ABDmdmETjA4cwsAgc4wGEROMABDmcGDnBk4RjjkqRUsaJ2kn76qSIJHJLAIUngkAQOSeCQBA5J4JAkcEgChyRwSAKHJHBIEjgkgUMSOCSBQxI4JIFDksAhCRySwCEJHJLAIUngkAQOSeCQBA5JH+4B7vdvBGvPnD0AAAAASUVORK5CYII=";
const PLAN_PDF =
  "JVBERi0xLjQKMSAwIG9iago8PCAvVHlwZSAvQ2F0YWxvZyAvUGFnZXMgMiAwIFIgPj4KZW5kb2JqCjIgMCBvYmoKPDwgL1R5cGUgL1BhZ2VzIC9LaWRzIFszIDAgUl0gL0NvdW50IDEgPj4KZW5kb2JqCjMgMCBvYmoKPDwgL1R5cGUgL1BhZ2UgL1BhcmVudCAyIDAgUiAvTWVkaWFCb3ggWzAgMCAzMDAgMjAwXSAvQ29udGVudHMgNCAwIFIgL1Jlc291cmNlcyA8PCAvRm9udCA8PCAvRjEgNSAwIFIgPj4gPj4gPj4KZW5kb2JqCjQgMCBvYmoKPDwgL0xlbmd0aCA1MCA+PgpzdHJlYW0KQlQgL0YxIDIwIFRmIDMwIDEyMCBUZCAoU3luYyBmaXg6IHRlc3QgcGxhbikgVGogRVQKZW5kc3RyZWFtCmVuZG9iago1IDAgb2JqCjw8IC9UeXBlIC9Gb250IC9TdWJ0eXBlIC9UeXBlMSAvQmFzZUZvbnQgL0hlbHZldGljYSA+PgplbmRvYmoKeHJlZgowIDYKMDAwMDAwMDAwMCA2NTUzNSBmIAowMDAwMDAwMDA5IDAwMDAwIG4gCjAwMDAwMDAwNTggMDAwMDAgbiAKMDAwMDAwMDExNSAwMDAwMCBuIAowMDAwMDAwMjQxIDAwMDAwIG4gCjAwMDAwMDAzNDEgMDAwMDAgbiAKdHJhaWxlcgo8PCAvU2l6ZSA2IC9Sb290IDEgMCBSID4+CnN0YXJ0eHJlZgo0MTEKJSVFT0YK";

/** A folder outside the session's folders that the session's own words name (the host opens it and what is inside it), and its files. */
export const OUTSIDE_FOLDER = "~/Evidence/owner-proxy";
const OUTSIDE_FILES: Readonly<Record<string, () => Uint8Array>> = {
  "report.md": () => text("# Owner pass\n\nAccepted at phone and desktop width.\n"),
  "notes/steps.md": () => text("1. Open the panel\n2. Read the listing\n"),
};

/** The bytes of each file by its path in the folder. */
const FILES: Readonly<Record<string, () => Uint8Array>> = {
  "docs/sync-fix.md": () => text(SYNC_FIX),
  "docs/queue-latency.png": () => fromBase64(CHART_PNG),
  "docs/test-plan.pdf": () => fromBase64(PLAN_PDF),
  "src/sync/queue.ts": () => text(QUEUE_TS),
  "src/sync/generated.ts": () => text(bigLines()),
  "README.md": () => text("# Sylo\n\nSomeone you text.\n"),
};

/** Folders of the scripted folder that hold nothing, which no file's path makes. */
const EMPTY_FOLDERS: readonly string[] = ["docs/drafts"];
/** When the scripted entries last changed, in seconds since 1970 (2026-11-10 12:00 UTC). */
const CHANGED = 1_794_052_800;

const SECRET_NAME = /(^\.env|^id_(rsa|dsa|ecdsa|ed25519)$|\.(pem|key|p12|pfx|jks|keystore|kdbx|asc|gpg)$)/i;

/** What the scripted host answers a `file` ask: part `part` of `path` when it is a file of the folder the session works in. */
export function filePartOf(folder: string, path: string, part: number): FilePart {
  const home = path.replace(/^\/Users\/[^/]+\//, "~/");
  const outside = home.startsWith(`${OUTSIDE_FOLDER}/`) ? OUTSIDE_FILES[home.slice(OUTSIDE_FOLDER.length + 1)] : undefined;
  if (outside !== undefined) return partOf(outside(), home.split("/").pop() ?? home, part);
  if (!home.startsWith(`${folder}/`)) return { ok: false, code: "outside_folders" };
  const rel = home.slice(folder.length + 1);
  const name = rel.split("/").pop() ?? rel;
  if (SECRET_NAME.test(name) || rel.split("/").some((s) => s === ".git" || s === ".ssh")) return { ok: false, code: "not_allowed", detail: "secret_store" };
  const make = FILES[rel];
  if (make === undefined) return { ok: false, code: "not_found" };
  return partOf(make(), name, part);
}

function partOf(bytes: Uint8Array, name: string, part: number): FilePart {
  const parts = Math.ceil(bytes.length / REMOTE_FILE_PART_BYTES);
  if (part < 1 || part > parts) return { ok: false, code: "failed", detail: "part" };
  const slice = bytes.subarray((part - 1) * REMOTE_FILE_PART_BYTES, part * REMOTE_FILE_PART_BYTES);
  return { ok: true, name, size: bytes.length, part, parts, data: encodeBase64url(slice) };
}

/** The bytes of a file of the folder, for a test to compare with what a viewer was handed. */
export function fixtureBytes(rel: string): Uint8Array | undefined {
  return FILES[rel]?.();
}

/**
 * What the scripted host answers a `listing` ask: the folders and files under `path` when it lies in the folder the session works in (folders first, then by name), the
 * host's refusals for a place outside it, a hidden one, a file and nothing there.
 */
export function listingOf(folder: string, path: string): Listing {
  const home = path.replace(/^\/Users\/[^/]+\//, "~/");
  if (home === OUTSIDE_FOLDER) {
    const entries: ListedEntry[] = [
      { name: "notes", kind: "folder", mtime: CHANGED },
      { name: "report.md", kind: "file", size: OUTSIDE_FILES["report.md"]?.().length ?? 0, mtime: CHANGED },
    ];
    return { ok: true, name: "owner-proxy", entries, more: 0, truncated: false };
  }
  if (home !== folder && !home.startsWith(`${folder}/`)) return { ok: false, code: "outside_folders" };
  const rel = home === folder ? "" : home.slice(folder.length + 1);
  if (rel.split("/").some((s) => s.startsWith("."))) return { ok: false, code: "not_allowed", detail: "secret_store" };
  if (FILES[rel] !== undefined) return { ok: false, code: "not_found", detail: "not_a_folder" };
  const prefix = rel === "" ? "" : `${rel}/`;
  const entries = new Map<string, ListedEntry>();
  for (const key of [...Object.keys(FILES), ...EMPTY_FOLDERS.map((each) => `${each}/`)]) {
    if (!key.startsWith(prefix)) continue;
    const [next, ...rest] = key.slice(prefix.length).split("/");
    if (next === undefined || next === "") continue;
    if (rest.length > 0) entries.set(next, { name: next, kind: "folder", mtime: CHANGED });
    else entries.set(next, { name: next, kind: "file", size: FILES[key]?.().length ?? 0, mtime: CHANGED });
  }
  if (entries.size === 0 && rel !== "" && !EMPTY_FOLDERS.includes(rel)) return { ok: false, code: "not_found" };
  const sorted = [...entries.values()].sort(
    (a, b) => Number(b.kind === "folder") - Number(a.kind === "folder") || a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  );
  return { ok: true, name: rel === "" ? (folder.split("/").pop() ?? folder) : (rel.split("/").pop() ?? rel), entries: sorted, more: 0, truncated: false };
}
