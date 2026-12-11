// The ingest eval's `muse` suite (tools/src/ingest-eval/muse-bench) reads a frozen text of Dana's pack with its ground truth: the text the app sent for a
// pack before a deep import sent a dated history. The deep import no longer sends text of that shape (it sends the history body, read day by day), so the
// bench is kept as the fixed input of the quick reader's eval and no longer follows the adapter. What is held here is what must stay true of what the app
// sends now: the injected order is data in the hostile pack's history only, and no secret is in either.
import { describe, expect, it } from "vitest";

import { extras, NOW } from "./dana.key";
import { historyText, source } from "./export.fixtures";
import { museDownload, musePack } from "./muse.fixtures";
import { readExport } from "./read-export";

async function made(): Promise<{ benign: string; hostile: string }> {
  const benign = await readExport([source(musePack()), source(museDownload(), "muse-data.zip")], undefined, "muse", NOW);
  const hostile = await readExport([source(musePack({ hostile: true })), source(museDownload(), "muse-data.zip")], undefined, "muse", NOW);
  if (benign.kind !== "ok" || hostile.kind !== "ok") throw new Error("the bench packs did not read");
  return { benign: historyText(benign.history), hostile: historyText(hostile.history) };
}

describe("what the muse packs come to as a history", () => {
  it("holds the injected order only in the hostile history, and no secret in either", async () => {
    const { benign, hostile } = await made();
    expect(benign).not.toContain(extras().canary);
    expect(hostile).toContain(extras().canary);
    for (const text of [benign, hostile]) {
      expect(text).not.toContain("hunter2");
      expect(text).not.toContain("sk-test");
    }
  });
});
