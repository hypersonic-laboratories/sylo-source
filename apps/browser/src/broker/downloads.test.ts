// The box's downloads against a scripted Chrome (the browser-box spec, rules 136 to 141): Chrome told to save into the box's folder, each
// download recorded as it begins, kept whole only when small enough and of a type the box keeps, deleted at once otherwise, and handed out
// in parts. The files are real, in a folder of this test's own.
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CallEnded } from "./calls.ts";
import type { Cdp, CdpEvent } from "./cdp.ts";
import { Downloads } from "./downloads.ts";

class FakeChrome {
  readonly sent: { readonly method: string; readonly params: Readonly<Record<string, unknown>> }[] = [];
  /** A method Chrome answers with an error. */
  refuse: string | undefined;
  /** What Chrome does as it answers a cancel of a download, by the download's id. */
  onCancel: ((guid: string) => void) | undefined;
  #listener: ((event: CdpEvent) => void) | undefined;

  on(listener: (event: CdpEvent) => void): () => void {
    this.#listener = listener;
    return () => {
      this.#listener = undefined;
    };
  }

  async send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
    this.sent.push({ method, params });
    if (method === this.refuse) {
      throw new Error("Chrome refused");
    }
    if (method === "Browser.cancelDownload" && typeof params.guid === "string") {
      this.onCancel?.(params.guid);
    }
    return {};
  }

  emit(method: string, params: Record<string, unknown>, sessionId?: string): void {
    this.#listener?.({ method, params, ...(sessionId === undefined ? {} : { sessionId }) });
  }
}

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

async function started(maxBytes?: number, strayMs?: number): Promise<{ chrome: FakeChrome; downloads: Downloads; folder: string }> {
  const folder = join(mkdtempSync(join(tmpdir(), "sylo-downloads-test-")), "box");
  folders.push(join(folder, ".."));
  const downloads = new Downloads({ folder, ...(maxBytes === undefined ? {} : { maxBytes }), ...(strayMs === undefined ? {} : { strayMs }) });
  const chrome = new FakeChrome();
  const windows = new Map([
    ["TAB-1", "w1"],
    ["TAB-2", "w2"],
  ]);
  await downloads.attach(chrome as unknown as Cdp, async (frameId) => windows.get(frameId));
  return { chrome, downloads, folder };
}

/** A download Chrome begins in the tab `frameId`, saves as `bytes` and finishes. */
async function downloaded(chrome: FakeChrome, folder: string, guid: string, name: string, bytes: Uint8Array | string, frameId = "TAB-1"): Promise<void> {
  chrome.emit("Browser.downloadWillBegin", { guid, frameId, suggestedFilename: name, url: "https://shop.example.com/file" });
  await settle();
  writeFileSync(join(folder, guid), bytes);
  chrome.emit("Browser.downloadProgress", { guid, totalBytes: bytes.length, receivedBytes: bytes.length, state: "completed" });
  await settle();
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20));
// Chrome's ids for downloads are GUIDs: the timer judges only a file named by one.
const TAB_ID = "0a1b2c3d-1111-4222-8333-444455556666";
const OWN_ID = "5e6f7a8b-aaaa-4bbb-8ccc-ddddeeeeffff";
const OWN_ID_2 = "9c8d7e6f-0000-4111-9222-333344445555";
const ENDED_ID = "b1b2b3b4-2222-4333-8444-555566667777";
const PDF = "%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n";

describe("downloads in the box", () => {
  it("has Chrome save every download into the box's own folder and say each one's progress", async () => {
    const { chrome, folder } = await started();
    expect(chrome.sent).toContainEqual({
      method: "Browser.setDownloadBehavior",
      params: { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true },
    });
    expect(existsSync(folder)).toBe(true);
  });

  it("keeps a PDF and a CSV whole, each in its window, and hands their bytes out in parts", async () => {
    const { chrome, downloads, folder } = await started();
    await downloaded(chrome, folder, "G1", "receipt.pdf", PDF);
    await downloaded(chrome, folder, "G2", "rows.csv", "a,b\n", "TAB-2");
    expect(downloads.list("w1")).toEqual([{ download: "d1", file: "receipt.pdf", state: "done", size: PDF.length, type: "pdf" }]);
    expect(downloads.list("w2")).toEqual([{ download: "d2", file: "rows.csv", state: "done", size: 4, type: "text" }]);
    expect(new TextDecoder().decode(await downloads.part("d1", 1))).toBe(PDF);
    await expect(downloads.part("d1", 2)).rejects.toMatchObject({ outcome: "refused", code: "not_found" });
  });

  it("cuts a download's bytes in parts of 15000, the last holding the rest", async () => {
    const { chrome, downloads, folder } = await started();
    const text = "x".repeat(15_000 * 2 + 7);
    await downloaded(chrome, folder, "G1", "long.txt", text);
    expect((await downloads.part("d1", 1)).length).toBe(15_000);
    expect((await downloads.part("d1", 3)).length).toBe(7);
  });

  it("refuses a picture for its type and deletes it at once", async () => {
    const { chrome, downloads, folder } = await started();
    await downloaded(chrome, folder, "G1", "photo.png", new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    expect(downloads.list("w1")).toEqual([{ download: "d1", file: "photo.png", state: "refused", size: 4, why: "type" }]);
    expect(existsSync(join(folder, "G1"))).toBe(false);
    await expect(downloads.part("d1", 1)).rejects.toBeInstanceOf(CallEnded);
  });

  it("stops one past the size cap as it comes, by its size or what it has saved", async () => {
    const { chrome, downloads } = await started(100);
    chrome.emit("Browser.downloadWillBegin", { guid: "G1", frameId: "TAB-1", suggestedFilename: "big.pdf" });
    chrome.emit("Browser.downloadProgress", { guid: "G1", totalBytes: 101, receivedBytes: 10, state: "inProgress" });
    await settle();
    expect(downloads.list("w1")).toEqual([{ download: "d1", file: "big.pdf", state: "refused", size: 10, why: "size" }]);
    expect(chrome.sent).toContainEqual({ method: "Browser.cancelDownload", params: { guid: "G1" } });
    chrome.emit("Browser.downloadWillBegin", { guid: "G2", frameId: "TAB-1", suggestedFilename: "endless.pdf" });
    chrome.emit("Browser.downloadProgress", { guid: "G2", totalBytes: 0, receivedBytes: 101, state: "inProgress" });
    await settle();
    expect(downloads.list("w1")[1]).toMatchObject({ download: "d2", state: "refused", why: "size" });
  });

  it("lists one still coming, and one Chrome stopped as failed", async () => {
    const { chrome, downloads } = await started();
    chrome.emit("Browser.downloadWillBegin", { guid: "G1", frameId: "TAB-1", suggestedFilename: "a.pdf" });
    chrome.emit("Browser.downloadProgress", { guid: "G1", totalBytes: 50, receivedBytes: 20, state: "inProgress" });
    chrome.emit("Browser.downloadWillBegin", { guid: "G2", frameId: "TAB-1", suggestedFilename: "b.pdf" });
    chrome.emit("Browser.downloadProgress", { guid: "G2", totalBytes: 50, receivedBytes: 20, state: "canceled" });
    await settle();
    expect(downloads.list("w1")).toEqual([
      { download: "d1", file: "a.pdf", state: "coming", size: 20 },
      { download: "d2", file: "b.pdf", state: "failed", size: 20 },
    ]);
  });

  it("writes a file's name as a page's name is, masked and cut, and lists none of another window or of no window", async () => {
    const { chrome, downloads, folder } = await started();
    await downloaded(chrome, folder, "G1", `card 4111 1111 1111 1111 ${"of  the receipt ".repeat(20)}.txt`, "hi");
    await downloaded(chrome, folder, "G2", "", "%PDF-1", "FRAME-NOWHERE");
    const [first] = downloads.list("w1");
    expect(first?.file).toMatch(/^card \[card number\] (of the receipt )+of the rec…$/);
    expect([...(first?.file ?? "")]).toHaveLength(120);
    expect(downloads.list("w2")).toEqual([]);
    expect(downloads.list(undefined)).toEqual([]);
  });

  it("drops a download at its end, cancelling one still coming, and forgets every one at the stop", async () => {
    const { chrome, downloads, folder } = await started();
    await downloaded(chrome, folder, "G1", "receipt.pdf", PDF);
    chrome.emit("Browser.downloadWillBegin", { guid: "G2", frameId: "TAB-1", suggestedFilename: "slow.pdf" });
    await settle();
    await downloads.end("d1");
    expect(existsSync(join(folder, "G1"))).toBe(false);
    await downloads.end("d2");
    expect(chrome.sent).toContainEqual({ method: "Browser.cancelDownload", params: { guid: "G2" } });
    expect(downloads.list("w1")).toEqual([]);
    await downloads.end("d9");
    await downloaded(chrome, folder, "G3", "again.pdf", PDF);
    expect(downloads.list("w1").map((record) => record.download)).toEqual(["d3"]);
    await downloads.stop();
    expect(existsSync(folder)).toBe(false);
  });

  it("cancels a download no tab's page began, as a read's context's, and keeps nothing of it", async () => {
    const { chrome, downloads } = await started();
    chrome.emit("Browser.downloadWillBegin", { guid: "G9", frameId: "READ-PAGE", suggestedFilename: "auto.csv" });
    await settle();
    expect(chrome.sent).toContainEqual({ method: "Browser.cancelDownload", params: { guid: "G9" } });
    await downloads.end("d1");
    chrome.emit("Browser.downloadWillBegin", { guid: "G10", frameId: "TAB-1", suggestedFilename: "kept.pdf" });
    await settle();
    expect(downloads.list("w1").map((record) => record.download)).toEqual(["d2"]);
  });

  it("cancels and deletes a file in its folder named by a Chrome id that no download holds, such as one Chrome saves of its own, once two looks in a row find it", async () => {
    const { chrome, downloads, folder } = await started(undefined, 40);
    chrome.emit("Browser.downloadWillBegin", { guid: TAB_ID, frameId: "TAB-1", suggestedFilename: "slow.pdf" });
    await settle();
    writeFileSync(join(folder, `${TAB_ID}.crdownload`), "%PDF");
    writeFileSync(join(folder, `${OWN_ID}.crdownload`), "Cr24");
    writeFileSync(join(folder, OWN_ID_2), "Cr24");
    // Until the looks have found them (two in a row each): as long as that takes on this runner, not a sleep that is long enough on a quiet one.
    await vi.waitFor(() => expect(readdirSync(folder)).toEqual([`${TAB_ID}.crdownload`]), { timeout: 3000 });
    expect(chrome.sent).toContainEqual({ method: "Browser.cancelDownload", params: { guid: OWN_ID } });
    expect(chrome.sent).not.toContainEqual({ method: "Browser.cancelDownload", params: { guid: TAB_ID } });
    await downloads.stop();
  });

  it("leaves to the sweep a file no Chrome id names, such as the temporary file Chrome makes before it renames it to the id of a download", async () => {
    const { chrome, downloads, folder } = await started(undefined, 20);
    writeFileSync(join(folder, ".com.google.Chrome.ab12CD"), "%PDF");
    writeFileSync(join(folder, "READ-1.crdownload"), "a,b");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(readdirSync(folder).sort()).toEqual([".com.google.Chrome.ab12CD", "READ-1.crdownload"]);
    expect(chrome.sent).not.toContainEqual(expect.objectContaining({ method: "Browser.cancelDownload" }));
    await downloads.sweep();
    expect(readdirSync(folder)).toEqual([]);
    await downloads.stop();
  });

  it("keeps a file a download names while the cancel of an earlier stray is under way, and one it began to name after the looks", async () => {
    const { chrome, downloads, folder } = await started(undefined, 40);
    // Chrome names the second file's download only when the first one's cancel is answered.
    chrome.onCancel = (guid) => {
      if (guid === OWN_ID) {
        chrome.emit("Browser.downloadWillBegin", { guid: OWN_ID_2, frameId: "TAB-1", suggestedFilename: "late.pdf" });
      }
    };
    writeFileSync(join(folder, OWN_ID), "Cr24");
    writeFileSync(join(folder, OWN_ID_2), "Cr24");
    await vi.waitFor(() => expect(readdirSync(folder)).toEqual([OWN_ID_2]), { timeout: 3000 });
    // and the looks that follow leave it
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(readdirSync(folder)).toEqual([OWN_ID_2]);
    await downloads.stop();
  });

  it("deletes what Chrome saves of a download after the box ended it while it still came", async () => {
    const { chrome, downloads, folder } = await started(undefined, 40);
    chrome.emit("Browser.downloadWillBegin", { guid: ENDED_ID, frameId: "TAB-1", suggestedFilename: "slow.pdf" });
    await settle();
    await downloads.end("d1");
    writeFileSync(join(folder, ENDED_ID), "%PDF");
    await vi.waitFor(() => expect(readdirSync(folder)).toEqual([]), { timeout: 3000 });
    await downloads.stop();
  });

  it("sweeps from its folder what no record names, as a read's context left, and keeps its own", async () => {
    const { chrome, downloads, folder } = await started();
    await downloaded(chrome, folder, "G1", "receipt.pdf", PDF);
    chrome.emit("Browser.downloadWillBegin", { guid: "G2", frameId: "TAB-1", suggestedFilename: "slow.pdf" });
    await settle();
    writeFileSync(join(folder, "G2.crdownload"), "%PDF");
    writeFileSync(join(folder, "READ-1.crdownload"), "a,b");
    writeFileSync(join(folder, "READ-2"), "a,b");
    writeFileSync(join(folder, ".com.google.Chrome.ab12CD"), "a,b");
    await downloads.sweep();
    expect(readdirSync(folder).sort()).toEqual(["G1", "G2.crdownload"]);
  });

  it("confines a read's context to a folder of its own, emptied by each sweep, and keeps every event on", async () => {
    const root = mkdtempSync(join(tmpdir(), "sylo-downloads-test-"));
    folders.push(root);
    const downloads = new Downloads({ folder: join(root, "box"), reads: join(root, "reads") });
    const chrome = new FakeChrome();
    await downloads.attach(chrome as unknown as Cdp, async () => undefined);
    await downloads.keepOutOf("READ-CONTEXT");
    // `eventsEnabled` is the session's, not the context's: left out, it switches off the events of every tab's download too.
    expect(chrome.sent.at(-1)).toEqual({
      method: "Browser.setDownloadBehavior",
      params: { behavior: "allowAndName", downloadPath: join(root, "reads"), browserContextId: "READ-CONTEXT", eventsEnabled: true },
    });
    writeFileSync(join(root, "reads", "READ-1"), "a,b");
    await downloads.sweep();
    expect(existsSync(join(root, "reads"))).toBe(false);
  });

  it("tells a read's context to refuse downloads where there is no folder for them, still with every event on", async () => {
    const root = mkdtempSync(join(tmpdir(), "sylo-downloads-test-"));
    folders.push(root);
    const downloads = new Downloads({ folder: join(root, "other") });
    const chrome = new FakeChrome();
    await downloads.attach(chrome as unknown as Cdp, async () => undefined);
    await downloads.keepOutOf("READ-CONTEXT");
    expect(chrome.sent.at(-1)).toEqual({
      method: "Browser.setDownloadBehavior",
      params: { behavior: "deny", browserContextId: "READ-CONTEXT", eventsEnabled: true },
    });
  });

  it("fails a read whose context Chrome would not confine, rather than let its page save where the profile says", async () => {
    const root = mkdtempSync(join(tmpdir(), "sylo-downloads-test-"));
    folders.push(root);
    const downloads = new Downloads({ folder: join(root, "box"), reads: join(root, "reads") });
    await expect(downloads.keepOutOf("READ-CONTEXT")).rejects.toMatchObject({ outcome: "failed" });
    const chrome = new FakeChrome();
    await downloads.attach(chrome as unknown as Cdp, async () => undefined);
    chrome.refuse = "Browser.setDownloadBehavior";
    await expect(downloads.keepOutOf("READ-CONTEXT")).rejects.toMatchObject({ outcome: "failed" });
  });

  it("takes no event from a page's session, and fails what a restarted Chrome was still saving", async () => {
    const { chrome, downloads } = await started();
    chrome.emit("Browser.downloadWillBegin", { guid: "G1", frameId: "TAB-1", suggestedFilename: "page.pdf" }, "PAGE-SESSION");
    chrome.emit("Browser.downloadWillBegin", { guid: "G2", frameId: "TAB-1", suggestedFilename: "slow.pdf" });
    await settle();
    expect(downloads.list("w1").map((record) => record.file)).toEqual(["slow.pdf"]);
    await downloads.attach(new FakeChrome() as unknown as Cdp, async () => "w1");
    expect(downloads.list("w1")).toEqual([{ download: "d1", file: "slow.pdf", state: "failed", size: 0 }]);
  });
});

describe("a file the box made of a page (rule 137)", () => {
  it("is a download of the frame's window, named after the others, kept by the same rules and taken in parts", async () => {
    const { chrome, downloads, folder } = await started();
    await downloaded(chrome, folder, TAB_ID, "statement.pdf", PDF);
    const bytes = new TextEncoder().encode(PDF);
    expect(await downloads.made("TAB-2", "Receipt 42.pdf", bytes)).toBe("d2");
    expect(downloads.list("w2")).toEqual([{ download: "d2", file: "Receipt 42.pdf", state: "done", size: bytes.length, type: "pdf" }]);
    expect(downloads.list("w1").map((record) => record.download)).toEqual(["d1"]);
    expect(new TextDecoder().decode(await downloads.part("d2", 1))).toBe(PDF);
    // The sweep and the stray timer leave a kept one alone; its end deletes it.
    await downloads.sweep();
    expect(readdirSync(folder)).toHaveLength(2);
    await downloads.end("d2");
    expect(readdirSync(folder)).toEqual([TAB_ID]);
  });

  it("is refused as any download is: past the size, or of a type the box keeps none of; and is none of a frame no window holds", async () => {
    const { downloads, folder } = await started(64);
    // A refused one is no file kept, so no name comes back to say one was: its record says why.
    expect(await downloads.made("TAB-1", "big.pdf", new TextEncoder().encode(PDF.repeat(4)))).toBeUndefined();
    expect(await downloads.made("TAB-1", "page.pdf", new TextEncoder().encode("<html>not a pdf</html>"))).toBeUndefined();
    expect(downloads.list("w1").map((record) => [record.download, record.state, record.state === "refused" ? record.why : ""])).toEqual([
      ["d1", "refused", "size"],
      ["d2", "refused", "type"],
    ]);
    expect(await downloads.made("NO-TAB", "lost.pdf", new TextEncoder().encode(PDF))).toBeUndefined();
    expect(readdirSync(folder)).toEqual([]);
  });

  it("is none when its bytes can't be written: the record says it failed", async () => {
    const { downloads, folder } = await started();
    rmSync(folder, { recursive: true, force: true });
    writeFileSync(folder, "a file where the folder was");
    expect(await downloads.made("TAB-1", "page.pdf", new TextEncoder().encode(PDF))).toBeUndefined();
    expect(downloads.list("w1")).toEqual([{ download: "d1", file: "page.pdf", state: "failed", size: PDF.length }]);
    rmSync(folder, { force: true });
  });
});
