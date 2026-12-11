// Puts listing.json on Google Play's en-US listing: title, short and full description, the phone screenshots and the 512 icon.
//   node tools/store-listing/sync-play.mjs              show what differs; the edit is opened and deleted, nothing is committed
//   node tools/store-listing/sync-play.mjs --apply      write it and commit the edit (Play then sends the changes for review)
//   --release <versionCode> [--notes <text>]   also put that already-uploaded bundle on production in the same edit
//   --shots <dir>   a folder holding play/NN.png from render.mjs (rendered when --apply and not given)
// The feature graphic and the release tracks are not touched here.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { assertListing, descriptionFor, here, loadListing, play } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const apply = args.includes("--apply");
const LANG = "en-US";
const listing = loadListing();
assertListing(listing);
const want = { language: LANG, title: listing.name, shortDescription: listing.shortDescription, fullDescription: descriptionFor(listing, "play") };

let shotsDir = flag("--shots");
if (!shotsDir && apply) {
  shotsDir = fs.mkdtempSync(path.join(os.tmpdir(), "store-shots-out-"));
  execFileSync("node", [path.join(here, "render.mjs"), "--out", shotsDir, "--only", "play"], { stdio: "inherit" });
}
const phones = shotsDir
  ? fs
      .readdirSync(path.join(shotsDir, "play"))
      .filter((f) => /^\d\d\.png$/.test(f))
      .sort()
      .map((f) => path.join(shotsDir, "play", f))
  : [];
const icon = path.join(here, "../../apps/app/assets/images/icon.png");
const icon512 = path.join(os.tmpdir(), `play-icon-${process.pid}.png`);
execFileSync("python3", [
  "-I",
  "-c",
  "import sys;from PIL import Image;Image.open(sys.argv[1]).convert('RGB').resize((512,512),Image.LANCZOS).save(sys.argv[2])",
  icon,
  icon512,
]);

const p = play();
const edit = (await p.call("POST", "/edits", {})).id;
let committed = false;
try {
  const have = await p.call("GET", `/edits/${edit}/listings/${LANG}`);
  const differ = ["title", "shortDescription", "fullDescription"].filter((k) => (have[k] ?? "").replace(/\r\n/g, "\n").trim() !== want[k]);
  const live = (kind) => p.call("GET", `/edits/${edit}/listings/${LANG}/${kind}`).then((r) => r.images?.length ?? 0);
  console.log("text differing:", differ.join(", ") || "none");
  console.log(`phone screenshots on Play: ${await live("phoneScreenshots")}; to send: ${phones.length || "(not rendered; pass --shots)"}`);
  if (apply) {
    await p.call("PUT", `/edits/${edit}/listings/${LANG}`, want);
    for (const [kind, files] of [
      ["icon", [icon512]],
      ["phoneScreenshots", phones],
    ]) {
      await p.call("DELETE", `/edits/${edit}/listings/${LANG}/${kind}`);
      for (const f of files) {
        await p.call("POST", `/edits/${edit}/listings/${LANG}/${kind}?uploadType=media`, null, { raw: fs.readFileSync(f), host: p.upload });
      }
      const n = await live(kind);
      if (n !== files.length) {
        throw new Error(`${kind}: ${n} on Play after sending ${files.length}`);
      }
      console.log(`${kind}: ${n} sent`);
    }
    const code = flag("--release");
    if (code) {
      const bundles = (await p.call("GET", `/edits/${edit}/bundles`)).bundles?.map((b) => String(b.versionCode)) ?? [];
      if (!bundles.includes(code)) {
        throw new Error(`versionCode ${code} is not uploaded (have ${bundles.join(", ")})`);
      }
      const notes = flag("--notes") || "Bug fixes and improvements.";
      await p.call("PUT", `/edits/${edit}/tracks/production`, {
        track: "production",
        releases: [{ name: code, status: "completed", versionCodes: [code], releaseNotes: [{ language: LANG, text: notes }] }],
      });
      console.log(`production release set to versionCode ${code}`);
    }
    await p.call("POST", `/edits/${edit}:validate`);
    await p.call("POST", `/edits/${edit}:commit`);
    committed = true;
    console.log("committed; Play now shows the changes as sent for review");
  }
} finally {
  fs.rmSync(icon512, { force: true });
  if (!committed) {
    await p.call("DELETE", `/edits/${edit}`).catch(() => {});
  }
}
