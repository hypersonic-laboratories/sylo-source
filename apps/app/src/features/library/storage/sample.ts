/**
 * The storage of the sample-data build: eight apps and five parts that add up, in four situations (the sample plan's own 1.2 GB of 5 GB; nearly full; full; a
 * Pod giving 1 TB of its disk), answering the asks a signed-in build makes of your Sylo (../source.ts). Bytes are decimal like the Plan screen's.
 * Nothing here is reachable from a signed-in build.
 */
import type { DriveAppLine, DriveClass, DrivePart, DrivePlace, DriveUsage } from "@/core/files/drive-usage";

import type { AppFolder, AppFolderFile } from "./folder";

const MB = 1e6;
const GB = 1e9;
const DAY = 86_400_000;

export type SampleScenario = "ok" | "near" | "full" | "pod" | "buckets" | "away" | "emptying";
export const SAMPLE_SCENARIOS: readonly SampleScenario[] = ["ok", "near", "full", "pod", "buckets", "away", "emptying"];

type Seed = { id: string; files: number; data: number; count: number; list: readonly (readonly [string, AppFolderFile["kind"], number, number])[] };

// bytes at the "ok" scale (decimal), the folder's biggest files (name, kind, bytes, days ago)
const SEEDS: readonly Seed[] = [
  {
    id: "podcast-clips",
    files: 1_412 * MB,
    data: 6.4 * MB,
    count: 61,
    list: [
      ["Hard Fork, 41 min.m4a", "audio", 142 * MB, 0],
      ["Acquired, Costco, 94 min.m4a", "audio", 118 * MB, 1],
      ["Decoder, Vision Pro, 52 min.m4a", "audio", 96 * MB, 3],
      ["Transcript, Hard Fork.txt", "text", 2.1 * MB, 0],
      ["Clip list.csv", "sheet", 180e3, 3],
    ],
  },
  {
    id: "trip-planner",
    files: 604 * MB,
    data: 3.8 * MB,
    count: 34,
    list: [
      ["Lisbon guidebook.pdf", "pdf", 96 * MB, 1],
      ["Offline map, Lisbon.pdf", "pdf", 88 * MB, 4],
      ["Lisbon itinerary.pdf", "pdf", 24.1 * MB, 1],
      ["Hotel Avenida booking.pdf", "pdf", 6.4 * MB, 4],
      ["Packing list.txt", "text", 2e3, 5],
    ],
  },
  {
    id: "recipe-box",
    files: 478 * MB,
    data: 4.1 * MB,
    count: 212,
    list: [
      ["Cookbook scans, Samin.pdf", "pdf", 212 * MB, 3],
      ["Focaccia, step photos.png", "image", 31 * MB, 3],
      ["Meal plan, week 45.pdf", "pdf", 2.1 * MB, 2],
      ["Weeknight dal.html", "html", 960e3, 0],
      ["Shopping list.txt", "text", 1e3, 3],
    ],
  },
  {
    id: "home-inventory",
    files: 386 * MB,
    data: 9.2 * MB,
    count: 148,
    list: [
      ["Room photos, living room.png", "image", 96 * MB, 15],
      ["Insurance list.pdf", "pdf", 41 * MB, 36],
      ["Sofa, serial photo.png", "image", 26.4 * MB, 15],
      ["Dyson V15 receipt.pdf", "pdf", 1.84 * MB, 8],
      ["Warranty tracker.csv", "sheet", 440e3, 15],
    ],
  },
  {
    id: "price-watch",
    files: 211.9 * MB,
    data: 2.1 * MB,
    count: 87,
    list: [
      ["Price history 2026.json", "text", 41.2 * MB, 0],
      ["Dyson V15 page.png", "image", 18.4 * MB, 1],
      ["Watchlist export.csv", "sheet", 12.9 * MB, 0],
      ["Flight YUL to YYZ, graph.png", "image", 9.7 * MB, 3],
      ["Alerts.html", "html", 6.3 * MB, 4],
    ],
  },
  {
    id: "reading-list",
    files: 146 * MB,
    data: 3.9 * MB,
    count: 203,
    list: [
      ["The Quiet Part.pdf", "pdf", 38 * MB, 3],
      ["How a heat pump works.html", "html", 11 * MB, 0],
      ["Semi-charmed life.html", "html", 9.4 * MB, 1],
      ["Archive of saved pages.html", "html", 7.2 * MB, 4],
    ],
  },
  {
    id: "expenses",
    files: 88 * MB,
    data: 1.9 * MB,
    count: 59,
    list: [
      ["Receipts scan, Q3.pdf", "pdf", 31 * MB, 3],
      ["Q3 travel expenses.pdf", "pdf", 1.84 * MB, 3],
      ["Porter, K7Q2.pdf", "pdf", 920e3, 3],
      ["Reimbursement form.pdf", "pdf", 1.84 * MB, 3],
      ["Ledger.csv", "sheet", 2.1 * MB, 3],
    ],
  },
  {
    id: "habits",
    files: 31 * MB,
    data: 5 * MB,
    count: 12,
    list: [
      ["Year in review.png", "image", 12.2 * MB, 5],
      ["Streaks, 2026.csv", "sheet", 640e3, 0],
      ["Run log.json", "text", 4.1 * MB, 0],
    ],
  },
];

/** A Pod with a bucket the person gave it (`?storage=buckets`), one that can't be reached (`away`) and one being emptied (`emptying`). */
const wasabi = (state: DrivePlace["state"], used: number): readonly DrivePlace[] => [
  { id: "disk", kind: "disk", role: "store", used: 412 * GB, capacity: 1000 * GB, state: "ready", name: "This Mac" },
  { id: "wasabi", kind: "s3", role: "store", used, capacity: 100 * GB, state, name: "Wasabi" },
  { id: "cloud", kind: "cloud", role: "backup", used: 3.1 * GB, capacity: 25 * GB, state: "ready", name: "Sylo cloud" },
];

type Spec = { limit: number; used: number; apps: number; files: number; memory: number; other: number; places?: readonly DrivePlace[] };

const POD = { limit: 1000 * GB, used: 412 * GB, apps: 57.7 * GB, files: 96 * GB, memory: 2.4 * GB, other: 44.6 * GB };

const SPECS: Record<SampleScenario, Spec> = {
  ok: { limit: 5 * GB, used: 1.2 * GB, apps: 290 * MB, files: 260 * MB, memory: 60 * MB, other: 170 * MB },
  near: { limit: 5 * GB, used: 4.8 * GB, apps: 1_600 * MB, files: 1_100 * MB, memory: 200 * MB, other: 300 * MB },
  full: { limit: 5 * GB, used: 5 * GB, apps: 1_600 * MB, files: 1_300 * MB, memory: 200 * MB, other: 300 * MB },
  pod: {
    limit: 1000 * GB,
    used: 412 * GB,
    apps: 57.7 * GB,
    files: 96 * GB,
    memory: 2.4 * GB,
    other: 44.6 * GB,
    places: [
      { id: "disk", kind: "disk", role: "store", used: 412 * GB, capacity: 1000 * GB, state: "ready", name: "This Mac" },
      { id: "cloud", kind: "cloud", role: "backup", used: 3.1 * GB, capacity: 25 * GB, state: "ready", name: "Sylo cloud" },
    ],
  },
  buckets: { ...POD, places: wasabi("ready", 12 * GB) },
  away: { ...POD, places: wasabi("away", 12 * GB) },
  emptying: { ...POD, places: wasabi("leaving", 4 * GB) },
};

let scenario: SampleScenario = "ok";
/** Apps whose data was cleared in this session, and the apps' sizes after the scenario's own. */
const cleared = new Set<string>();

export function setSampleScenario(next: SampleScenario): void {
  scenario = next;
  cleared.clear();
}

export function sampleScenarioFrom(word: string | undefined): SampleScenario | undefined {
  return SAMPLE_SCENARIOS.find((s) => s === word);
}

const total = (lines: readonly DriveAppLine[]) => lines.reduce((n, a) => n + a.files + a.data, 0);

/** Every app's line at the scenario's scale, cleared or not. */
function lines(spec: Spec): DriveAppLine[] {
  const k = spec.apps / SEEDS.reduce((n, a) => n + a.files + a.data, 0);
  return SEEDS.map((a) => ({ app: a.id, files: Math.round(a.files * k), data: Math.round(a.data * k), count: a.count }));
}

/** The storage of the scenario: the five parts add up to `used` exactly (photos and video is what the others leave), the apps' part is the apps' own lines. */
export function sampleUsage(): DriveUsage {
  const spec = SPECS[scenario];
  const all = lines(spec);
  const apps = all.filter((a) => !cleared.has(a.app)).sort((a, b) => b.files + b.data - (a.files + a.data));
  // a cleared app's bytes are gone from the total, not moved into another part
  const used = spec.used - (total(all) - total(apps));
  const bytes: Record<DriveClass, number> = {
    files: spec.files,
    photos: used - spec.files - spec.memory - spec.other - total(apps),
    apps: total(apps),
    memory: spec.memory,
    other: spec.other,
  };
  const parts: DrivePart[] = (["files", "photos", "apps", "memory", "other"] as const).map((cls) => ({ class: cls, bytes: bytes[cls] }));
  return { used, limit: spec.limit, parts, apps, ...(spec.places ? { places: spec.places } : {}) };
}

/** An app's folder: its biggest files, viewable; the rest only counted. */
export function sampleFolder(app: string, now: number): AppFolder | undefined {
  const seed = SEEDS.find((a) => a.id === app);
  if (!seed || cleared.has(app)) return undefined;
  // the folder's files are at the scenario's scale too, so they never add up to more than the app's own line
  const k = SPECS[scenario].apps / SEEDS.reduce((n, a) => n + a.files + a.data, 0);
  const files = seed.list.map(([name, kind, bytes, days]) => ({ name, kind, bytes: Math.max(1000, Math.round(bytes * k)), at: now - days * DAY }));
  return { files, count: seed.count };
}

/** Clear this app's data: its lines leave the apps and the total. Answers the bytes freed, or undefined for an app that is not there to clear. */
export function sampleClear(app: string): { freed: number } | undefined {
  if (cleared.has(app)) return undefined;
  const line = lines(SPECS[scenario]).find((a) => a.app === app);
  if (!line) return undefined;
  cleared.add(app);
  return { freed: line.files + line.data };
}
