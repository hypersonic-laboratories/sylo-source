// Puts listing.json on an App Store Connect version: name, subtitle, promotional text, keywords, description, URLs and the screenshots.
//   node tools/store-listing/sync-apple.mjs --version 1.0.1            show what differs, change nothing
//   node tools/store-listing/sync-apple.mjs --version 1.0.1 --apply    write it (renders the screenshots first when --shots is not given)
//   --shots <dir>   a folder holding ios/NN.png from render.mjs
//   --whats-new <text>   the version's "What's New" text
// It only writes to a version that App Review is not holding: a version waiting for or in review is refused, because editing it
// pulls it out of the queue. The 1024 icon is not here: App Store Connect takes it from the binary (apps/app/assets/images/icon.png).

import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { asc, assertListing, descriptionFor, here, loadListing } from "./lib.mjs";

const args = process.argv.slice(2);
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const apply = args.includes("--apply");
const versionString = flag("--version");
if (!versionString) {
  throw new Error("usage: sync-apple.mjs --version <x.y.z> [--apply] [--shots <dir>] [--whats-new <text>]");
}
const APP = process.env.APP_ID || "6820082193";
const EDITABLE = new Set(["PREPARE_FOR_SUBMISSION", "READY_FOR_REVIEW", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "INVALID_BINARY"]);
const SET_TYPE = "APP_IPHONE_67";

const listing = loadListing();
assertListing(listing);
const want = {
  description: descriptionFor(listing, "apple"),
  keywords: listing.keywords,
  promotionalText: listing.promotionalText,
  supportUrl: listing.urls.support,
  marketingUrl: listing.urls.marketing,
};
const wantInfo = { name: listing.name, subtitle: listing.subtitle };

const a = asc();
const versions = (await a.get(`/v1/apps/${APP}/appStoreVersions?filter[platform]=IOS&limit=20`)).data;
const ver = versions.find((v) => v.attributes.versionString === versionString);
if (!ver) {
  throw new Error(`no iOS version ${versionString} in App Store Connect (create it first)`);
}
const state = ver.attributes.appStoreState;
const editable = EDITABLE.has(state);
console.log(`version ${versionString} is ${state}${editable ? "" : ": read-only here, nothing will be written"}`);
if (apply && !editable) {
  throw new Error(`refusing to write to a version in ${state}`);
}

const loc = (await a.get(`/v1/appStoreVersions/${ver.id}/appStoreVersionLocalizations`)).data.find((l) => l.attributes.locale === "en-US");
if (!loc) {
  throw new Error("the version has no en-US localization");
}
const infos = (await a.get(`/v1/apps/${APP}/appInfos`)).data;
// The appInfo that goes with this version is the one still editable; a live or in-review one is read for the diff only.
const info = infos.find((i) => EDITABLE.has(i.attributes.appStoreState)) || infos[0];
if (apply && !EDITABLE.has(info.attributes.appStoreState)) {
  throw new Error(`refusing to write: the app info is ${info.attributes.appStoreState}`);
}
const infoLoc = (await a.get(`/v1/appInfos/${info.id}/appInfoLocalizations`)).data.find((l) => l.attributes.locale === "en-US");

const diffs = (have, wanted) =>
  Object.entries(wanted)
    .filter(([k, v]) => (have[k] ?? "") !== v)
    .map(([k]) => k);
const verDiff = diffs(loc.attributes, want);
const infoDiff = diffs(infoLoc.attributes, wantInfo);
console.log("version text differing:", verDiff.join(", ") || "none");
console.log("app info differing:", infoDiff.join(", ") || "none", `(appInfo ${info.attributes.appStoreState})`);

const sets = (await a.get(`/v1/appStoreVersionLocalizations/${loc.id}/appScreenshotSets`)).data;
const set = sets.find((s) => s.attributes.screenshotDisplayType === SET_TYPE);
const haveShots = set ? (await a.get(`/v1/appScreenshotSets/${set.id}/appScreenshots`)).data : [];
const md5 = (f) => crypto.createHash("md5").update(fs.readFileSync(f)).digest("hex");
let shotsDir = flag("--shots");
const needRender = !shotsDir && (apply || args.includes("--check-shots"));
if (needRender) {
  shotsDir = fs.mkdtempSync(path.join(os.tmpdir(), "store-shots-out-"));
  execFileSync("node", [path.join(here, "render.mjs"), "--out", shotsDir, "--only", "ios"], { stdio: "inherit" });
}
const files = shotsDir
  ? fs
      .readdirSync(path.join(shotsDir, "ios"))
      .filter((f) => f.endsWith(".png"))
      .sort()
      .map((f) => path.join(shotsDir, "ios", f))
  : [];
if (files.length) {
  if (files.length !== listing.screenshots.ios.length) {
    throw new Error(`${files.length} rendered, listing wants ${listing.screenshots.ios.length}`);
  }
  const same = haveShots.length === files.length && haveShots.every((s, i) => s.attributes.sourceFileChecksum === md5(files[i]));
  console.log(`screenshots: ${haveShots.length} on the version, ${files.length} rendered, ${same ? "identical" : "differ"}`);
  if (same && apply) {
    console.log("screenshots already match; leaving them");
  }
  if (apply && !same) {
    await replaceShots();
  }
} else {
  console.log(
    `screenshots: ${haveShots.length} on the version (${haveShots.map((s) => s.attributes.fileName).join(", ")}); pass --shots <dir> or --check-shots to compare`,
  );
}

if (apply) {
  const whatsNew = flag("--whats-new");
  const attrs = { ...want, ...(whatsNew ? { whatsNew } : {}) };
  await a.call("PATCH", `/v1/appStoreVersionLocalizations/${loc.id}`, { data: { type: "appStoreVersionLocalizations", id: loc.id, attributes: attrs } });
  if (infoDiff.length) {
    try {
      await a.call("PATCH", `/v1/appInfoLocalizations/${infoLoc.id}`, { data: { type: "appInfoLocalizations", id: infoLoc.id, attributes: wantInfo } });
    } catch (e) {
      // A name another account holds is refused with 409; the subtitle still goes, and the name stays as it was.
      if (!String(e.message).includes("409")) {
        throw e;
      }
      console.log(`name "${wantInfo.name}" refused (409); keeping "${infoLoc.attributes.name}"`);
      await a.call("PATCH", `/v1/appInfoLocalizations/${infoLoc.id}`, {
        data: { type: "appInfoLocalizations", id: infoLoc.id, attributes: { subtitle: wantInfo.subtitle } },
      });
    }
  }
  console.log("listing text written");
}

async function replaceShots() {
  let setId = set?.id;
  if (!setId) {
    setId = (
      await a.call("POST", "/v1/appScreenshotSets", {
        data: {
          type: "appScreenshotSets",
          attributes: { screenshotDisplayType: SET_TYPE },
          relationships: { appStoreVersionLocalization: { data: { type: "appStoreVersionLocalizations", id: loc.id } } },
        },
      })
    ).data.id;
  }
  for (const s of haveShots) {
    await a.call("DELETE", `/v1/appScreenshots/${s.id}`);
  }
  const ids = [];
  for (const f of files) {
    const buf = fs.readFileSync(f);
    const made = (
      await a.call("POST", "/v1/appScreenshots", {
        data: {
          type: "appScreenshots",
          attributes: { fileName: path.basename(f), fileSize: buf.length },
          relationships: { appScreenshotSet: { data: { type: "appScreenshotSets", id: setId } } },
        },
      })
    ).data;
    for (const op of made.attributes.uploadOperations) {
      const headers = Object.fromEntries(op.requestHeaders.map((h) => [h.name, h.value]));
      const r = await fetch(op.url, { method: op.method, headers, body: buf.subarray(op.offset, op.offset + op.length) });
      if (!r.ok) {
        throw new Error(`upload of ${path.basename(f)} failed: ${r.status}`);
      }
    }
    await a.call("PATCH", `/v1/appScreenshots/${made.id}`, {
      data: { type: "appScreenshots", id: made.id, attributes: { uploaded: true, sourceFileChecksum: md5(f) } },
    });
    ids.push(made.id);
  }
  await a.call("PATCH", `/v1/appScreenshotSets/${setId}/relationships/appScreenshots`, { data: ids.map((id) => ({ type: "appScreenshots", id })) });
  for (let i = 0; i < 30; i++) {
    const now = (await a.get(`/v1/appScreenshotSets/${setId}/appScreenshots`)).data;
    if (now.every((s) => s.attributes.assetDeliveryState.state === "COMPLETE")) {
      return console.log(`screenshots: ${now.length} uploaded and complete`);
    }
    if (now.some((s) => s.attributes.assetDeliveryState.state === "FAILED")) {
      throw new Error("a screenshot failed processing");
    }
    await new Promise((ok) => setTimeout(ok, 4000));
  }
  throw new Error("screenshots did not finish processing");
}
