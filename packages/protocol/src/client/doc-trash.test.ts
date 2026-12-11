// Capability `doc_trash`: documents and pictures your Sylo made go to Trash for 30 days. A Trash frame names them in `docs` only from a connection that said it, and a
// connection that did not is told a trashed document as gone.
import { describe, expect, it } from "vitest";
import type { ArtifactRef } from "./artifacts.ts";
import { CAPS } from "./caps.ts";
import { receiveClientFrame } from "./codec.ts";
import { HeldFiles } from "./files-held.ts";
import { CAP_LOWERINGS, forCaps, PROTOCOL_MINOR, type ServerFrame } from "./frames.ts";

const open = (caps: string[]) => ({ role: "client", minor: PROTOCOL_MINOR, caps: new Set(caps) }) as const;
const FILE = "fAAAAAAAAAAAAAAAAAAAAA";
// biome-ignore lint/security/noSecrets: an example document id, not a secret
const DOC = "k3J9x0Qm1uV2aB7cD4eF5g";
const ref: ArtifactRef = {
  id: DOC,
  kind: "document",
  format: "md",
  title: "Weekly report",
  version: 1,
  state: "ready",
  excerpt: "Six things happened.",
  bytes: 20,
  at: "2026-10-16T09:00:00.000Z",
  changedAt: "2026-10-16T09:04:12.000Z",
  kept: false,
};

describe("doc_trash", () => {
  it("is a capability without a minor that is lowered for a connection that did not say it", () => {
    expect(CAPS.doc_trash).not.toHaveProperty("minor");
    expect(CAP_LOWERINGS.some(([cap]) => cap === "doc_trash")).toBe(true);
  });

  it.each(["items_trash", "items_restore"])("takes %s naming docs only from a connection that said it, with or without files beside them", (type) => {
    const both = JSON.stringify({ v: 1, type, opId: "t-1", items: [FILE], docs: [DOC] });
    const docsOnly = JSON.stringify({ v: 1, type, opId: "t-2", items: [], docs: [DOC] });
    expect(receiveClientFrame("open", both, open(["drive_folders", "drive_trash"]))).toMatchObject({ ok: false, code: "invalid_frame" });
    expect(receiveClientFrame("open", both, open(["drive_folders", "drive_trash", "doc_trash"]))).toMatchObject({ ok: true });
    expect(receiveClientFrame("open", docsOnly, open(["drive_folders", "drive_trash", "doc_trash"]))).toMatchObject({ ok: true });
    const none = JSON.stringify({ v: 1, type, opId: "t-3", items: [] });
    expect(receiveClientFrame("open", none, open(["drive_folders", "drive_trash", "doc_trash"]))).toMatchObject({ ok: false });
    const twice = JSON.stringify({ v: 1, type, opId: "t-4", items: [], docs: [DOC, DOC] });
    expect(receiveClientFrame("open", twice, open(["drive_folders", "drive_trash", "doc_trash"]))).toMatchObject({ ok: false });
  });

  it("tells a connection that did not say it a trashed document as gone, a Trash page without docs, and `invalid` as not found", () => {
    const trashed: ServerFrame = { type: "artifact", artifact: { ...ref, trashed: 5 } };
    expect(forCaps(trashed, new Set(["doc_trash"]))).toEqual(trashed);
    expect(forCaps(trashed, new Set())).toEqual({ type: "artifact_gone", id: DOC });
    const live: ServerFrame = { type: "artifact", artifact: ref };
    expect(forCaps(live, new Set())).toEqual(live);
    const page: ServerFrame = { type: "files_page", requestId: "r", files: [], docs: [{ ...ref, trashed: 5 }] };
    expect(forCaps(page, new Set(["doc_trash"]))).toEqual(page);
    expect(forCaps(page, new Set())).toEqual({ type: "files_page", requestId: "r", files: [] });
    const list: ServerFrame = { type: "artifacts_page", requestId: "r", artifacts: [ref, { ...ref, id: "Z".repeat(22), trashed: 5 }] };
    expect(forCaps(list, new Set())).toEqual({ type: "artifacts_page", requestId: "r", artifacts: [ref] });
    const refused: ServerFrame = { type: "artifact_result", opId: "o", outcome: "refused", code: "invalid" };
    expect(forCaps(refused, new Set(["doc_trash"]))).toEqual(refused);
    expect(forCaps(refused, new Set())).toEqual({ ...refused, code: "not_found" });
  });

  it("sends docs from the client only where the connection said it", () => {
    const sent: string[] = [];
    const told: unknown[] = [];
    const caps = { docTrash: false };
    const files = new HeldFiles({
      open: () => true,
      minor: () => PROTOCOL_MINOR,
      companion: () => false,
      folders: () => true,
      driveFolders: () => true,
      driveUpload: () => true,
      driveTrash: () => true,
      docTrash: () => caps.docTrash,
      send: (wire) => void sent.push(wire),
      tell: (event) => void told.push(event),
    });
    expect(files.takesDocTrash).toBe(false);
    files.trashItems("o-1", [], [DOC]);
    expect(sent).toEqual([]);
    expect(told).toMatchObject([{ kind: "files_result", opId: "o-1", outcome: "unsupported" }]);
    files.trashItems("o-2", [FILE]);
    expect(JSON.parse(sent[0] ?? "{}")).toMatchObject({ type: "items_trash", items: [FILE] });
    expect(JSON.parse(sent[0] ?? "{}")).not.toHaveProperty("docs");
    caps.docTrash = true;
    expect(files.takesDocTrash).toBe(true);
    files.restoreItems("o-3", [], [DOC]);
    expect(JSON.parse(sent[1] ?? "{}")).toMatchObject({ type: "items_restore", items: [], docs: [DOC] });
  });
});
