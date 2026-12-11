// Apps installed from the Hub follow the Hub (the hub spec, rule 29; client protocol rule 1087, capability `pod_app_update`). When a device connects, each app whose source is the
// Hub is compared with the entry of the signed index this build carries: a newer version that asks for nothing more than the installed one is installed at once and the person is told
// nothing; one that asks for more is stored and waits for their OK while the installed version keeps running. No fetch, no timer, no model and no paid call: it is a read of files the
// build carries. Logs say ids, versions and counts, never a manifest's words, an origin or a key's name.
import type { AppManifest } from "@sylo/bundle/manifest";
import type { UpdateAdd } from "@sylo/protocol/client/pod-bundles";
import type { Log } from "../log.ts";
import type { HubOther } from "../skills/hub.ts";
import { PodRefusal, type PodRegistry } from "./registry.ts";
import type { KeptItem } from "./store.ts";

/** The key a thing an app asks for is told apart by, and how it reads to the person. */
type Asked = readonly [key: string, add: UpdateAdd];

/** Canonical JSON: members in name order at every level, so two schedule entries that mean the same are one. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (typeof value === "object" && value !== null) {
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([name, each]) => `${JSON.stringify(name)}:${canonical(each)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Every permission a manifest asks for, each with the words a person is shown for it. */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one list of everything a manifest can ask for, each kind a short loop
function asked(app: AppManifest["app"]): Asked[] {
  const out: Asked[] = [];
  for (const capability of app.capabilities) {
    out.push([`cap:${capability.api}`, { kind: "use", what: capability.api }]);
    for (const origin of capability.origins ?? []) {
      out.push([`origin:${capability.api}:${origin}`, { kind: "reach", what: origin }]);
    }
  }
  for (const secret of app.secrets ?? []) {
    for (const origin of secret.origins) {
      out.push([`key:${secret.name}:${origin}`, { kind: "key", what: secret.label, to: origin }]);
    }
    for (const how of ["body", "json"] as const) {
      if (secret[how] === true) {
        out.push([`key:${secret.name}:${how}`, { kind: "keyin", what: secret.label, to: how }]);
      }
    }
  }
  for (const entry of app.server?.schedule ?? []) {
    out.push([`run:${canonical(entry)}`, { kind: "run", what: entry.run, to: "every" in entry ? `every ${entry.every}` : `at ${entry.at.join(", ")}` }]);
  }
  return out;
}

/**
 * What `next` asks for that `old` did not: a capability, an origin of one, a key's target origin or its use in a body, a schedule entry. Wording, code, screens, tables, actions and
 * anything taken away are not growth. Pure, and the one place that decides whether an update needs the person.
 */
export function permissionAdds(old: AppManifest, next: AppManifest): UpdateAdd[] {
  const had = new Set(asked(old.app).map(([key]) => key));
  return asked(next.app)
    .filter(([key]) => !had.has(key))
    .map(([, add]) => add);
}

/** The Hub's pod apps as the pass reads them: the index they were read from and the entries that checked out. */
export interface HubPods {
  readonly index: string;
  readonly others: readonly HubOther[];
  /** False for a head that has run out: it says what was withdrawn (rule 8) and is no source to install or update from. Absent means it stands. */
  readonly fresh?: boolean;
  /** What the head withdrew: the hashes it names, and the apps withdrawn as a whole (rule 28). Absent means the pass reads none. */
  readonly withdrawn?: { readonly hashes: ReadonlySet<string>; readonly entries: ReadonlySet<string> };
}

/**
 * Whether the head withdrew the version of this item's app that is installed (the hub spec, rule 28): the zip it was installed from is named by a withdrawal, or, for an item that
 * did not keep its zip's hash, its whole entry was withdrawn.
 */
export function isWithdrawn(item: KeptItem, withdrawn: HubPods["withdrawn"]): boolean {
  if (withdrawn === undefined || item.kind !== "app" || item.source.from !== "hub") {
    return false;
  }
  return item.source.zip === undefined ? withdrawn.entries.has(item.source.entry) : withdrawn.hashes.has(item.source.zip);
}

export interface HubUpdateHost {
  readonly registry: PodRegistry;
  /** The Hub's pod apps this build carries, from a head that stands; undefined where there is none. */
  readonly pods: () => Promise<HubPods | undefined>;
  /** The installed manifest of an app, or undefined where it cannot be read. */
  readonly installed: (id: string) => AppManifest | undefined;
  /** One content-free row on the app's activity list. */
  readonly noted: (app: string, method: string) => void;
  readonly log: Log;
}

/** The entry of the Hub this item may be updated from: installed from it, the same app id, a newer version than installed and than the one the person went back from. */
function candidateFor(item: KeptItem, pods: HubPods): (HubOther & { readonly pod: NonNullable<HubOther["pod"]> }) | undefined {
  const source = item.source;
  if (item.kind !== "app" || source.from !== "hub") {
    return undefined;
  }
  const entry = pods.others.find((each) => each.id === source.entry && each.kind === "app");
  const pod = entry?.pod;
  if (entry === undefined || pod === undefined || pod.manifest.id !== item.id || entry.version <= item.version || entry.version <= (item.declined ?? 0)) {
    return undefined;
  }
  return { ...entry, pod };
}

/**
 * One pass over the registry. Returns whether every Hub item was handled: a refusal (the day's installs spent, no room, keys not held) leaves the Hub's index unseen so the next
 * activation tries again. Only an item whose source is this entry of the Hub is touched, and an update that adds anything is never installed here.
 */
export async function updateFromHub(host: HubUpdateHost): Promise<boolean> {
  const pods = await host.pods();
  if (pods === undefined || pods.fresh === false) {
    return false;
  }
  let handled = true;
  for (const item of host.registry.list()) {
    const entry = candidateFor(item, pods);
    if (entry !== undefined && (item.waiting === undefined || item.waiting.version < entry.version)) {
      handled = (await updateOne(host, item, entry)) && handled;
    }
  }
  return handled;
}

/** One item brought to one newer entry: installed when it asks for nothing more, kept waiting when it does. False when it was refused and is to be tried again. */
async function updateOne(host: HubUpdateHost, item: KeptItem, entry: HubOther & { readonly pod: NonNullable<HubOther["pod"]> }): Promise<boolean> {
  const installed = host.installed(item.id);
  const line = { app: item.id, from: item.version, to: entry.version };
  if (installed === undefined) {
    return false;
  }
  try {
    const adds = permissionAdds(installed, entry.pod.manifest);
    if (adds.length > 0) {
      await host.registry.stage(item.id, entry.pod.files, adds);
      host.log("podb.update", { ...line, held: true, adds: adds.length });
      return true;
    }
    const source = item.source.from === "hub" ? { ...item.source, zip: entry.pod.hash } : item.source;
    const done = await host.registry.install({ files: entry.pod.files, source, outside: true, replace: true, update: true });
    if (!done.ok) {
      host.log("podb.update", { ...line, refused: "invalid" });
      return false;
    }
    host.noted(item.id, "hub.updated");
    host.log("podb.update", { ...line, held: false, adds: 0 });
    return true;
  } catch (error) {
    if (!(error instanceof PodRefusal)) {
      throw error;
    }
    host.log("podb.update", { ...line, refused: error.code });
    return false;
  }
}
