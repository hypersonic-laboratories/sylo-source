// The seed as the apps carry it (the hub spec, rule 19): one JSON file per environment, made from `seed/<env>/` and `keys/<env>.json`, which an app
// build imports and its Hub reader checks as a first launch would. The file holds only what the seed and the pinned keys hold, so a test can
// remake it and refuse a file that has drifted.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { decode } from "./cbor.ts";
import type { Environment } from "./keys.ts";
import { KEYS, SEEDS } from "./seed.ts";

/** Where the app reads the bundle of `env`: an asset file (`.seed`), not a JSON module the app bundle compiles in (apps/app/metro.config.js). */
export function bundlePath(env: Environment): string {
  return fileURLToPath(new URL(`../../app/src/features/hub/seed/${env}.seed`, import.meta.url));
}

/** The text of `env`'s bundle for the apps: `wholeBundleOf` without the zips of pod apps (`appFilesOf`). */
export function bundleOf(env: Environment): string {
  return `${JSON.stringify(appFilesOf(wholeBundleOf(env)), null, 2)}\n`;
}

/** The pinned keys, the head, the index as text and every blob, the binary ones in base64. The edge's copy is cut from this one, as it reads the pod apps' zips. */
export function wholeBundleOf(
  env: Environment,
): WholeBundle & { readonly env: Environment; readonly keys: object[]; readonly issued: number; readonly head: string } {
  const dir = join(fileURLToPath(SEEDS), env);
  const head = readFileSync(join(dir, "head"));
  const outer = decode(head) as { readonly body: Uint8Array };
  const named = decode(outer.body) as { readonly issued: number; readonly index: Uint8Array };
  const { issued } = named;
  // The index the head names, not whatever else the folder holds.
  const indexName = Buffer.from(named.index).toString("hex");
  const pinned = JSON.parse(readFileSync(join(fileURLToPath(KEYS), `${env}.json`), "utf8")) as { keys: { generation: number; publicKey: string }[] };
  const keys = pinned.keys.map(({ generation, publicKey }) => ({ generation, publicKey }));
  const blobs: Record<string, string> = {};
  for (const name of readdirSync(join(dir, "blob")).sort()) {
    blobs[name] = readFileSync(join(dir, "blob", name)).toString("base64");
  }
  return {
    env,
    keys,
    issued,
    head: head.toString("base64"),
    index: { hash: indexName, text: readFileSync(join(dir, "index", indexName), "utf8") },
    blobs,
  };
}

/**
 * `bundle` without the zips of pod apps (the hub spec, rule 29): the app's copy lists a pod entry's page and never its code, which only the edge installs from. The bundle `bundleOf`
 * reads holds every blob of the seed, so the zip is taken out here.
 */
export function appFilesOf<T extends WholeBundle>(bundle: T): T {
  const index = JSON.parse(bundle.index.text) as { entries: { pod?: string }[] };
  const pods = new Set(index.entries.flatMap((entry) => entry.pod ?? []));
  return { ...bundle, blobs: Object.fromEntries(Object.entries(bundle.blobs).filter(([hash]) => !pods.has(hash))) };
}

/** Where the edge reads the bundle of `env`: a module that holds the bundle's text, so the Worker needs no JSON import. */
export function edgeBundlePath(env: Environment): string {
  return fileURLToPath(new URL(`../../edge/src/skills/seed-${env}.ts`, import.meta.url));
}

/**
 * The text of the edge's copy of `env`'s bundle (the hub spec, rule 19: what each build of the apps and the edge carries). The edge reads skills, and souls
 * to inspect, so it carries the same keys, head and index, and only the files a skill or a soul names: its body, its earlier bodies and its further files, and
 * the code and manifest of an app that runs from a bundle (the hub spec, rule 27), never a picture.
 */
export function edgeBundleOf(env: Environment): string {
  const text = JSON.stringify(edgeFilesOf(wholeBundleOf(env)));
  return [
    "// biome-ignore-all format: generated, the seed's text on one line as the generator writes it.",
    "// biome-ignore-all lint/security/noSecrets: public keys, hashes and signed text, never a secret.",
    "// The Hub seed of this environment as the edge carries it (hub spec, rule 19): written by `pnpm --filter @sylo/hub bundle`, never by hand.",
    "// The same keys, head and index as the app's, and only the files skills and souls name, and the code of apps that run from a bundle.",
    `export const HUB_SEED_TEXT = ${JSON.stringify(text)};`,
    "",
  ].join("\n");
}

interface WholeBundle {
  readonly index: { readonly hash?: string; readonly text: string };
  readonly blobs: Readonly<Record<string, string>>;
}

interface EdgeEntry {
  readonly kind: string;
  readonly body?: string;
  readonly past?: unknown[];
  readonly files?: { hash: string }[];
  readonly bundle?: string;
  readonly manifest?: string;
  readonly pod?: string;
}

/**
 * The files of one entry the edge reads: a skill's and a soul's (a soul only to inspect it, the commands spec, rule 180), and an app's code (an app page names no file it reads, but its
 * code does: a bundle's, or a pod app's zip, rule 29). A skill's earlier bodies are hashes; an app's earlier versions are objects whose old code the edge never runs or audits, so it carries none.
 */
function edgeReads(entry: EdgeEntry): string[] {
  if (entry.kind !== "skill" && entry.kind !== "soul" && !(entry.kind === "app" && (entry.bundle !== undefined || entry.pod !== undefined))) {
    return [];
  }
  const earlier = (entry.past ?? []).filter((each): each is string => typeof each === "string");
  return [entry.body, entry.bundle, entry.manifest, entry.pod, ...earlier, ...(entry.files ?? []).map((file) => file.hash)].filter(
    (hash) => hash !== undefined,
  );
}

/** `bundle` with only the blobs the edge reads (see `edgeBundleOf`). */
export function edgeFilesOf<T extends WholeBundle>(bundle: T): T {
  const index = JSON.parse(bundle.index.text) as { entries: EdgeEntry[] };
  const named = new Set(index.entries.flatMap(edgeReads));
  const blobs: Record<string, string> = {};
  for (const hash of [...named].sort()) {
    const blob = bundle.blobs[hash];
    if (blob !== undefined) {
      blobs[hash] = blob;
    }
  }
  return { ...bundle, blobs };
}

export function writeBundle(env: Environment): string {
  const path = bundlePath(env);
  writeFileSync(path, bundleOf(env));
  writeFileSync(edgeBundlePath(env), edgeBundleOf(env));
  return path;
}
