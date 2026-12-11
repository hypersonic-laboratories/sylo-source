// Downloads and uploads against Chrome in a real box (the browser-box spec, rules 136 to 142), on local test pages: a page that offers a PDF,
// a CSV, a picture and a file past the cap, kept, refused for its type and refused for its size, each in the box's own folder and handed out
// in parts; a read's context downloading nothing; and a page's file field, and a label of one, taking a file your Sylo sends, which the page
// then reads. It starts one box in local Docker from the built image, so it runs only when asked: SYLO_BOX_TEST=1 (build first).
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type DownloadRecord, readBoxDownloads } from "@sylo/protocol/box/downloads";
import { BOX_MINOR } from "@sylo/protocol/box/frames";
import { MAX_UPLOAD_BYTES, UPLOAD_PART_BYTES } from "@sylo/protocol/box/ops";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { docker, ENABLED, netLogSummary, observed, SHOP, Sylo, settle, startTestBox, type TestBox } from "./e2e.ts";

const NAME = "sylo-downloads-e2e";
const PAGES = SHOP;
const STEP_MS = 90_000;
const PDF = "%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n";
const CSV = "item,price\nlamp,cheap\n";

// The test pages, served over TLS from inside the box. `/files` offers four downloads and two file fields, each of which writes what it was
// given into the page; `/auto` downloads a file as it opens, for a read.
const PAGES_SERVER = `
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
const files = \`<!doctype html><title>Your files</title><h1>Your files</h1>
<p><a href="/receipt.pdf" download>Download the receipt</a></p>
<p><a href="/statement.csv" download>Download the statement</a></p>
<p><a href="/photo.png" download>Download the photo</a></p>
<p><a href="/big.txt" download>Download the big file</a></p>
<p><label>Receipt to send <input type="file" id="receipt"></label></p>
<p id="sent">Nothing chosen yet</p>
<p><label for="statement" role="button" tabindex="0">Attach the statement</label><input type="file" id="statement" hidden></p>
<p id="attached">Nothing attached yet</p>
<p><label>Any file to send <input type="file" id="anyfile"></label></p>
<p id="anyout">Nothing chosen yet</p>
<script>
const show = (input, out) => input.addEventListener("change", async () => {
  const file = input.files[0];
  document.getElementById(out).textContent = file === undefined ? "Nothing" : "Chose " + file.name + " of " + file.size + " bytes: " + (await file.text()).slice(0, 40);
});
// A file of any kind reports its name, size, type and the SHA-256 of its bytes, which the test compares with the file it sent.
document.getElementById("anyfile").addEventListener("change", async () => {
  const file = document.getElementById("anyfile").files[0];
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
  // In groups of four bytes, since a whole 64-digit hex string is masked as a secret in the text the box reads back.
  const hex = Array.from(hash, (byte, at) => (at > 0 && at % 4 === 0 ? " " : "") + byte.toString(16).padStart(2, "0")).join("");
  document.getElementById("anyout").textContent = "Got " + file.name + " " + file.size + " " + file.type + " " + hex;
});
show(document.getElementById("receipt"), "sent");
show(document.getElementById("statement"), "attached");
</script>\`;
const auto = '<!doctype html><title>Auto</title><p>A page that downloads.</p><script>const a = document.createElement("a"); a.href = "/statement.csv"; a.download = "auto.csv"; document.body.append(a); a.click();</script>';
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
createServer({ key: readFileSync("/tmp/pages-key.pem"), cert: readFileSync("/tmp/pages-cert.pem") }, (req, res) => {
  const path = new URL(req.url, "https://shop.example.com").pathname;
  if (path === "/receipt.pdf") return res.writeHead(200, { "content-type": "application/pdf" }).end(${JSON.stringify(PDF)});
  if (path === "/statement.csv") return res.writeHead(200, { "content-type": "text/csv" }).end(${JSON.stringify(CSV)});
  if (path === "/photo.png") return res.writeHead(200, { "content-type": "image/png" }).end(png);
  if (path === "/big.txt") {
    const size = 11 * 1024 * 1024;
    res.writeHead(200, { "content-type": "text/plain", "content-length": String(size) });
    return res.end(Buffer.alloc(size, 0x61));
  }
  const body = { "/files": files, "/auto": auto }[path];
  res.writeHead(body === undefined ? 404 : 200, { "content-type": "text/html; charset=utf-8" }).end(body ?? "not found");
}).listen(8443);
`;

/** The window's downloads once none is still coming, or once 20 seconds have gone. */
async function downloadsSettled(sylo: Sylo, wanted: number): Promise<readonly DownloadRecord[]> {
  for (let tries = 0; ; tries++) {
    const records = readBoxDownloads(await sylo.done("downloads"));
    if (records === undefined) {
      throw new Error("not a downloads answer");
    }
    if ((records.length >= wanted && records.every((record) => record.state !== "coming")) || tries >= 80) {
      return records;
    }
    await settle(250);
  }
}

async function clicked(sylo: Sylo, page: string, name: string): Promise<void> {
  const found = observed(page).nodes.find((each) => each.role === "link" && each.ref !== undefined && (each.name ?? "") === name);
  if (found?.ref === undefined) {
    throw new Error(`no link "${name}" in:\n${page}`);
  }
  await sylo.done("click", { ref: found.ref, role: found.role, name });
}

/** The field, of any role, whose name holds `name`, as a call names it. */
// The page reports a digest in groups of four bytes (see its script); the same groups of the digest the test computed.
function grouped(hex: string): string {
  return hex.match(/.{8}/gu)?.join(" ") ?? hex;
}

function field(page: string, name: string): { ref: string; role: string; name?: string } {
  const found = observed(page).nodes.find((each) => each.ref !== undefined && (each.name ?? "").includes(name));
  if (found?.ref === undefined) {
    throw new Error(`no field "${name}" in:\n${page}`);
  }
  return { ref: found.ref, role: found.role, ...(found.name === undefined ? {} : { name: found.name }) };
}

describe.skipIf(!ENABLED)("downloads and uploads in a box", () => {
  let test: TestBox;
  let sylo: Sylo;
  let page = "";
  let started = 0;

  // What the box's folder holds of the downloads this test's pages began. It is never simply empty: early on Chrome saves its own models there, which
  // no tab began and it tells the box nothing of. They are packages beginning `Cr24`, and empty files once a sweep has taken their part.
  const pagesDownloads = async (): Promise<string[]> => {
    const script =
      'cd /home/neko/box-downloads && for file in $(ls -A); do if [ -s "$file" ] && [ "$(head -c 4 "$file")" != Cr24 ]; then echo "$file"; fi; done';
    return (await docker([...test.user, "sh", "-c", script])).split("\n").filter((line) => line !== "");
  };

  beforeAll(async () => {
    started = Date.now();
    test = await startTestBox({ name: NAME, slot: 10, port: 20_263, udpPort: 20_265, brokerPort: 20_264, pages: PAGES_SERVER, netLog: true });
    sylo = new Sylo(test.box.brokerUrl, test.box.secret);
    await sylo.hello;
    page = await sylo.done("open", { url: `${PAGES}/files` });
  }, 180_000);

  afterAll(async () => {
    try {
      sylo.close();
    } finally {
      await test.stop();
    }
  }, 60_000);

  it(
    "says it keeps downloads and takes uploads, at the box's minor",
    async () => {
      const hello = await sylo.hello;
      expect(hello.minor).toBe(BOX_MINOR);
      expect(hello.ops).toEqual(expect.arrayContaining(["downloads", "download_part", "download_end", "upload"]));
      expect(readBoxDownloads(await sylo.done("downloads"))).toEqual([]);
    },
    STEP_MS,
  );

  it(
    "keeps a PDF and a CSV a page offers, in the box's own folder, and hands their bytes out whole",
    async () => {
      await clicked(sylo, page, "Download the receipt");
      await clicked(sylo, page, "Download the statement");
      const records = await downloadsSettled(sylo, 2);
      expect(records).toEqual([
        { download: "d1", file: "receipt.pdf", state: "done", size: PDF.length, type: "pdf" },
        { download: "d2", file: "statement.csv", state: "done", size: CSV.length, type: "text" },
      ]);
      expect(new TextDecoder().decode(decodeBase64url(await sylo.done("download_part", { download: "d1", part: 1 })))).toBe(PDF);
      expect(new TextDecoder().decode(decodeBase64url(await sylo.done("download_part", { download: "d2", part: 1 })))).toBe(CSV);
      expect(await pagesDownloads()).toHaveLength(2);
      expect(await docker([...test.user, "ls", "-A", "/home/neko/profile/Default"])).not.toContain("receipt");
      for (const download of ["d1", "d2"]) {
        expect(JSON.parse(await sylo.done("download_end", { download }))).toEqual({ download, ended: true });
      }
      expect(readBoxDownloads(await sylo.done("downloads"))).toEqual([]);
      expect(await pagesDownloads()).toEqual([]);
    },
    STEP_MS,
  );

  it(
    "refuses a picture for its type and a file past 10 MiB for its size, keeping nothing of either",
    async () => {
      await clicked(sylo, page, "Download the photo");
      await clicked(sylo, page, "Download the big file");
      const records = await downloadsSettled(sylo, 2);
      expect(records).toEqual([
        expect.objectContaining({ download: "d3", file: "photo.png", state: "refused", why: "type" }),
        expect.objectContaining({ download: "d4", file: "big.txt", state: "refused", why: "size" }),
      ]);
      expect(await sylo.call("download_part", { download: "d3", part: 1 })).toMatchObject({ outcome: "refused", code: "not_found" });
      await settle(1000);
      expect(await pagesDownloads()).toEqual([]);
      for (const download of ["d3", "d4"]) {
        await sylo.done("download_end", { download });
      }
    },
    STEP_MS,
  );

  it(
    "downloads nothing in a read's context",
    async () => {
      const read = JSON.parse(await sylo.done("read", { url: `${PAGES}/auto` })) as { text: string };
      expect(read.text).toContain("A page that downloads.");
      await settle(2000);
      expect(readBoxDownloads(await sylo.done("downloads"))).toEqual([]);
      expect(await pagesDownloads()).toEqual([]);
    },
    STEP_MS,
  );

  it(
    "has Chrome fetch no model of its own, which would land in the box's folder with no word of it to the broker",
    async () => {
      // Chrome began them about twenty seconds after it started. It is told not to fetch them at all.
      await settle(Math.max(0, started + 60_000 - Date.now()));
      expect(await netLogSummary(test, 300)).not.toContain("optimizationguide-pa.googleapis.com/downloads");
    },
    STEP_MS,
  );

  it(
    "goes on keeping and refusing a tab's downloads after a read, which must not silence Chrome's word of them",
    async () => {
      await clicked(sylo, page, "Download the statement");
      await clicked(sylo, page, "Download the photo");
      const records = await downloadsSettled(sylo, 2);
      expect(records).toEqual([
        expect.objectContaining({ file: "statement.csv", state: "done", size: CSV.length, type: "text" }),
        expect.objectContaining({ file: "photo.png", state: "refused", why: "type" }),
      ]);
      for (const record of records) {
        await sylo.done("download_end", { download: record.download });
      }
      await settle(500);
      expect(await pagesDownloads()).toEqual([]);
    },
    STEP_MS,
  );

  it(
    "puts a file into a page's file field, and into the field a label names, which the page then reads as chosen",
    async () => {
      const csv = encodeBase64url(new TextEncoder().encode(CSV));
      const upload = { file: "statement.csv", part: 1, parts: 1, size: CSV.length, data: csv };
      expect(JSON.parse(await sylo.done("upload", { ...field(page, "Receipt to send"), ...upload }))).toEqual({ uploaded: CSV.length });
      expect(JSON.parse(await sylo.done("upload", { ...field(page, "Attach the statement"), ...upload, file: "../.hidden.csv" }))).toEqual({
        uploaded: CSV.length,
      });
      await settle(500);
      const now = observed(await sylo.done("observe"));
      const words = now.nodes.map((each) => each.name ?? "").join("\n");
      expect(words).toContain(`Chose statement.csv of ${CSV.length} bytes: item,price lamp,cheap`);
      expect(words).toContain(`Chose -.-.hidden.csv of ${CSV.length} bytes`);
    },
    STEP_MS,
  );

  // A file in parts as the edge sends one (rule 142), into the field `name` names; the page answers with the hash of what it holds.
  async function sendFile(name: string, bytes: Uint8Array, as: string): Promise<string> {
    const target = field(page, name);
    const parts = Math.ceil(bytes.length / UPLOAD_PART_BYTES);
    let last = "";
    for (let part = 1; part <= parts; part++) {
      const data = encodeBase64url(bytes.subarray((part - 1) * UPLOAD_PART_BYTES, part * UPLOAD_PART_BYTES));
      last = await sylo.done("upload", { ...target, file: as, part, parts, size: bytes.length, data });
    }
    expect(JSON.parse(last)).toEqual({ uploaded: bytes.length });
    await settle(1000);
    const words = observed(await sylo.done("observe")).nodes.map((each) => each.name ?? "");
    return words.find((each) => each.startsWith("Got ")) ?? "";
  }

  it(
    "puts a PDF and a picture from fixture files into a file field with their real bytes and types",
    async () => {
      for (const [file, type] of [
        ["sample.pdf", "application/pdf"],
        ["sample.png", "image/png"],
      ] as const) {
        const bytes = new Uint8Array(readFileSync(new URL(`../../test-fixtures/${file}`, import.meta.url)));
        expect(bytes.length).toBeGreaterThan(UPLOAD_PART_BYTES);
        const sha = grouped(createHash("sha256").update(bytes).digest("hex"));
        expect(await sendFile("Any file to send", bytes, file)).toBe(`Got ${file} ${bytes.length} ${type} ${sha}`);
      }
    },
    STEP_MS,
  );

  it(
    "takes a file of the most an upload holds, past the 1 MiB a document was, in order and whole",
    async () => {
      const bytes = new Uint8Array(MAX_UPLOAD_BYTES).map((_, at) => (at * 31 + (at >> 8)) & 0xff);
      const sha = grouped(createHash("sha256").update(bytes).digest("hex"));
      expect(await sendFile("Any file to send", bytes, "scan.bin")).toBe(`Got scan.bin ${bytes.length} application/octet-stream ${sha}`);
      const over = {
        ...field(page, "Any file to send"),
        file: "over.bin",
        part: 701,
        parts: 701,
        size: MAX_UPLOAD_BYTES + 1,
        data: encodeBase64url(new Uint8Array([1])),
      };
      expect(await sylo.call("upload", over)).toMatchObject({ outcome: "refused", code: "invalid_args" });
    },
    STEP_MS * 2,
  );

  it(
    "takes a file in parts, in order, and refuses a node that isn't a file field",
    async () => {
      const bytes = new Uint8Array(15_001).fill(0x62);
      const parts = { file: "long.txt", parts: 2, size: bytes.length };
      const target = field(page, "Receipt to send");
      expect(await sylo.call("upload", { ...target, ...parts, part: 2, data: encodeBase64url(bytes.subarray(15_000)) })).toMatchObject({
        outcome: "refused",
        code: "out_of_order",
      });
      expect(JSON.parse(await sylo.done("upload", { ...target, ...parts, part: 1, data: encodeBase64url(bytes.subarray(0, 15_000)) }))).toEqual({
        part: 1,
        parts: 2,
      });
      expect(JSON.parse(await sylo.done("upload", { ...target, ...parts, part: 2, data: encodeBase64url(bytes.subarray(15_000)) }))).toEqual({
        uploaded: 15_001,
      });
      const link = field(page, "Download the receipt");
      const one = { file: "a.txt", part: 1, parts: 1, size: 1, data: encodeBase64url(new Uint8Array([0x61])) };
      expect(await sylo.call("upload", { ...link, ...one })).toMatchObject({ outcome: "refused", code: "wrong_kind" });
    },
    STEP_MS,
  );
});
