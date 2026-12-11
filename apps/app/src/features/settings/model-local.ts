/**
 * Settings › Model › Local model, as a person reads it: a model that runs on the computer their Sylo lives on (Ollama, LM Studio or another app that speaks the OpenAI
 * format), found and tried by the desktop app on that computer (core/desktop/local-model.ts), and chosen as the one model that answers. Pure, so each entry, step
 * and sentence is tested without a screen (./model-local.test.ts).
 *
 *   here        On this computer   Local model · Ollama, LM Studio or another app. Nothing to pay.   the computer whose Sylo lives on it
 *   elsewhere   On Studio          Local model · Set it up on Studio, where your Sylo lives          a phone, a browser or another computer
 *   cloud       On your computer   Local model · A model on your own computer. Your Sylo has to live there too.  [Move]   a Sylo that lives in the cloud
 *
 *   the sheet:  1 Find (the apps on this computer)  2 Model (the ones Sylo can use)  3 Test (one real call with a tool)  → Use this model
 *               Find also has "Use another app": any app that speaks the OpenAI format, at an address typed here and with a key if it asks for one (the `app` step,
 *               still step 1), checked with a plain result before it goes on to Model. Where that address may point is this computer's to say (the desktop app's
 *               `local_model_*` commands answer a refusal with a code, `addressWords` says it); the page only types it, sends it there and keeps it while the sheet
 *               is open. The key is never shown back and never logged.
 *
 * What decides which: `offered` alone says a Sylo can use a model there (the Sylo reports it, whatever kind of computer or pod holds it: client protocol, rule 1070),
 * and the desktop app's own word that the Sylo lives on this computer says it is here. Nothing here reads which system the computer runs.
 * Copy: never agent, assistant, bot, self-hosted, server or host, and "Mac" only for a Mac, which these words never are; "room for a long chat", never tokens or
 * memory (client protocol, rules 1070 and 1071).
 */

import { plural, t } from "@lingui/core/macro";
import { LOCAL_APP_NAMES, LOCAL_CONTEXT, type LocalApp, type LocalKind, type ModelProvider } from "@sylo/protocol/client/model";
import type { AddressFailure, AddressProbe, Probe, ProbeApp, ProbeModel, TestAnswer, TypedApp, UseRefusal } from "@/core/desktop/local-model-commands";

export const LOCAL_NAME = () => t`Local model`;
/** Where the person gets each app. */
export const APP_DOWNLOADS: Readonly<Record<LocalApp, { readonly name: string; readonly url: string; readonly label: string }>> = {
  ollama: { name: "Ollama", url: "https://ollama.com/download", label: "ollama.com" },
  lmstudio: { name: "LM Studio", url: "https://lmstudio.ai", label: "lmstudio.ai" },
};
/** What a person does when an app is installed and its server is off. */
export const SERVER_OFF_HINT = (): Readonly<Record<LocalKind, string>> => ({
  ollama: t`Open Ollama and leave it running`,
  lmstudio: t`Open LM Studio, go to Developer and switch Status on`,
  openai: t`Open the app and leave it running`,
});
export const PRIVACY_HERE = () => t`Thinking happens on this computer and doesn’t leave it. Search and voice typing still use Sylo’s services.`;
export const PRIVACY_COMPUTER = () =>
  t`Thinking happens on your computer or at the private-network address you chose there. Search and voice typing still use Sylo’s services.`;
export const GET_MODEL_URL = "https://ollama.com/library";

/** Whether a typed address names this computer itself, where the thinking does not leave it. */
const isLoopback = (address: string): boolean => {
  const host = address
    .trim()
    .replace(/^[a-z]+:\/\//iu, "")
    .replace(/[/?#].*$/u, "")
    .replace(/^\[/u, "")
    .replace(/\]?(?::\d+)?$/u, "")
    .toLowerCase();
  return host === "localhost" || host === "::1" || /^127(?:\.\d+){3}$/u.test(host);
};

/**
 * The privacy line for an app at a typed address. An app at this computer's own address is not known to keep the thinking there (Jan, LiteLLM and others forward to
 * remote models), so the line says only where the questions go: to that app. One on the private network says where, over a network. Either way only Sylo's services are
 * outside, and "doesn't leave it" is said only of Ollama and LM Studio at their own places (`PRIVACY_HERE`), which are known not to forward.
 */
export const privacyAt = (address: string): string => {
  const at = shortAddress(address);
  return isLoopback(address)
    ? t`Thinking happens in the app at ${at} on this computer, and Sylo sends your questions only there. Search and voice typing still use Sylo’s services.`
    : t`Thinking happens at ${at}, on a private network, and your questions go only there. Search and voice typing still use Sylo’s services.`;
};

// ---- where the entry shows, and what it says ----

/** What the computer is called where its own name is not known. */
export const YOUR_COMPUTER = () => t`your computer`;

/**
 * Where this window stands to the Sylo's local model. `offered`: this Sylo offers one (it lives on a computer and can reach that computer's keeper, `offered` of
 * `model_settings`). `desktop`: the page is the desktop app's window. `hereHome`: that app says the Sylo lives on this computer. `viewHome`: this device's own chain or the
 * relay says it lives on a computer. Nothing of the system the computer runs is read.
 *   here       the computer whose Sylo lives on it: the guided sheet
 *   elsewhere  any other window of a Sylo that lives on a computer: where to set it up
 *   cloud      a Sylo in the cloud: local models are not for it
 *   none       a Sylo on a computer that offers none: nothing to promise
 */
export type LocalSeat = "here" | "elsewhere" | "cloud" | "none";

export function localSeat(input: { readonly offered: boolean; readonly desktop: boolean; readonly hereHome: boolean; readonly viewHome: boolean }): LocalSeat {
  if (input.offered) {
    return input.desktop && input.hereHome ? "here" : "elsewhere";
  }
  return input.hereHome || input.viewHome ? "none" : "cloud";
}

/** What the Model page shows for a local model where none is connected yet: nothing, or one row with its words. */
export type LocalEntry =
  | { readonly kind: "here"; readonly group: string; readonly line: string; readonly note: string }
  | { readonly kind: "elsewhere"; readonly group: string; readonly line: string; readonly note: string }
  | { readonly kind: "cloud"; readonly group: string; readonly line: string; readonly action?: string };

/** The line a Sylo in the cloud gets: there is no computer of theirs to run a model on. */
export const LOCAL_CLOUD_LINE = () => t`A model on your own computer. Your Sylo has to live there too.`;

/**
 * Which entry a window gets, by where it stands (`localSeat`). `name`: the computer the Sylo lives on, as the person knows it. `canMove`: a way to move the Sylo
 * to a computer exists in this build (then the cloud line has Move, which opens it; else the line stands alone and promises no way in).
 */
export function localEntry(input: {
  readonly seat: LocalSeat;
  readonly connected: boolean;
  readonly name?: string | undefined;
  readonly canMove?: boolean;
}): LocalEntry | undefined {
  if (input.connected || input.seat === "none") {
    return undefined;
  }
  const name = input.name ?? YOUR_COMPUTER();
  switch (input.seat) {
    case "here":
      return { kind: "here", group: t`On this computer`, line: t`Ollama, LM Studio or another app. Nothing to pay.`, note: PRIVACY_COMPUTER() };
    case "elsewhere":
      return {
        kind: "elsewhere",
        group: name === YOUR_COMPUTER() ? t`On your computer` : t`On ${name}`,
        line: t`Set it up on ${name}, where your Sylo lives`,
        note: t`A model on ${name} answers here while ${name} is on.`,
      };
    default:
      return { kind: "cloud", group: t`On your computer`, line: LOCAL_CLOUD_LINE(), ...(input.canMove === true ? { action: t`Move` } : {}) };
  }
}

// ---- the connected row ----

/** A model's name as a person reads it: the name a list gave, else its id made readable ("qwen3:30b" is "Qwen3 30B"). */
export function localModelLabel(id: string, known?: string): string {
  if (known !== undefined && known.trim() !== "") {
    return known.trim();
  }
  const bare = id.slice(id.lastIndexOf("/") + 1);
  const [head = bare, tag = ""] = bare.split(":");
  const size = /^(\d+(?:\.\d+)?)([bm])(?:$|[-_])/i.exec(tag) ?? /(?:^|-)(\d+(?:\.\d+)?)([bm])(?:$|-)/i.exec(head);
  const base = head
    .replace(/-(\d+(?:\.\d+)?[bm])(?=$|-).*$/i, "")
    .split("-")
    .filter(Boolean)
    .map((word) => (/^\d/.test(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ");
  const label = base === "" ? bare : base;
  return size ? `${label} ${size[1]}${(size[2] ?? "").toUpperCase()}` : label;
}

/** The app's name for a connection that names one. */
export const appName = (app: LocalKind | undefined): string => (app === undefined ? t`Your model app` : whoIs(app));

/** An app as a sentence names it. An app at a typed address has no name of its own: it is "your app" (`lead`: at the start of a sentence, "Your app"). */
export const whoIs = (app: LocalKind, lead = true): string => (app === "openai" ? (lead ? t`Your app` : t`your app`) : LOCAL_APP_NAMES[app]);

/**
 * The row's model line: "Qwen3 30B · Ollama". Where the person is not on the computer it runs on, where it runs follows ("… · on Studio", or "on your computer" when
 * the app doesn't know its name); on that computer itself (`computer` left out) it is not said.
 */
export function localRowModel(label: string, app: LocalKind | undefined, computer?: string): string {
  const base = app === undefined ? label : `${label} · ${LOCAL_APP_NAMES[app]}`;
  return computer === undefined ? base : t`${base} · on ${computer}`;
}

/**
 * What is wrong with a local connection, in the app's own words; undefined where the server's words stand. `here`: this window is on the computer the model runs on,
 * so it can fix it; elsewhere the words send the person to that computer, by `name`.
 */
export function localTrouble(status: string, app: LocalKind | undefined, here: boolean, name = YOUR_COMPUTER()): string | undefined {
  if (status === "disconnected") {
    const who = appName(app);
    return here ? t`${who} isn’t running` : t`Open Sylo on ${name}`;
  }
  if (status === "model_gone") {
    return t`That model is gone`;
  }
  return undefined;
}

/** The banner over the list while the local model could not answer. */
export function localBanner(
  kind: string,
  app: LocalKind | undefined,
  fellBack: boolean,
  fallbackOff: boolean,
  here = true,
  name = YOUR_COMPUTER(),
): string | undefined {
  const who = appName(app);
  const open = here ? t`Open it, then try again.` : t`Open Sylo on ${name} to fix it.`;
  const choose = here ? t`Fix it and choose another model.` : t`Open Sylo on ${name} to choose another.`;
  if (kind === "down") {
    if (fellBack) return t`${who} isn’t answering, so Sylo answered for now. ${open}`;
    if (fallbackOff) return t`${who} isn’t answering, and Fallback is off, so Sylo’s model didn’t step in. ${open}`;
    return t`${who} isn’t answering. ${open}`;
  }
  if (kind === "bad_model") {
    if (fellBack) return t`${who} no longer has the model you chose, so Sylo answered for now. ${choose}`;
    if (fallbackOff) return t`${who} no longer has the model you chose, and Fallback is off, so Sylo’s model didn’t step in. ${choose}`;
    return t`${who} no longer has the model you chose. ${choose}`;
  }
  return undefined;
}

/** What the sheet asks before the local model is removed. */
export const LOCAL_REMOVE = () => {
  const localName = LOCAL_NAME();
  return {
    title: t`Remove ${localName}?`,
    body: (answering: boolean) =>
      answering
        ? t`Sylo stops using this model and answers with its own instead. To use it again, you set it up again.`
        : t`Sylo stops using this model. To use it again, you set it up again.`,
  };
};

/**
 * The privacy line in the detail and on the page. This window holds no target for a kept choice (no page command reads `choice.json`), and an Ollama or an LM Studio may
 * have been kept at a typed address, so it says only what is true of every target (rule 1073), whatever the app or the window.
 */
export const localPrivacyLine = (): string => PRIVACY_COMPUTER();

/** "Room for a long chat" as the detail reads it: what the person gave the model, in words. */
export const roomLine = (context: number | undefined): string => {
  const size = context === undefined ? "" : thousands(context);
  return context === undefined ? t`Room for a long chat` : t`Room for a long chat (${size})`;
};

/** 32768 reads "32K". */
export const thousands = (n: number): string => `${Math.round(n / 1024)}K`;

// ---- the sheet's steps ----

export const LOCAL_STEPS = () => [t`Find`, t`Model`, t`Test`] as const;
export type LocalStep = "find" | "app" | "model" | "test";
/** The address and key of "Use another app" are a part of Find. */
export const localStepNumber = (step: LocalStep): 1 | 2 | 3 => (step === "find" || step === "app" ? 1 : step === "model" ? 2 : 3);

/** Where the sheet stands: the step, the app chosen at Find (or typed at its other app), and the model chosen at Model. */
export interface LocalGuided {
  readonly step: LocalStep;
  readonly app?: LocalKind;
  readonly model?: string;
  /**
   * The app came from "Use another app", so the address and key the person typed go with Model, Test and Use, whatever kind of app the check found there (an Ollama
   * or an LM Studio on another computer is the likeliest thing typed). The address belongs to the route through the sheet, never to the kind of app.
   */
  readonly typed?: true;
}

export const startLocal = (at: LocalStep = "find"): LocalGuided => ({ step: at });

export function chooseApp(g: LocalGuided, app: LocalKind): LocalGuided {
  return g.app === app && g.typed === undefined ? g : { step: g.step, app };
}

export const chooseLocalModel = (g: LocalGuided, model: string): LocalGuided => ({ ...g, model });

/** Opens "Use another app" from Find: nothing chosen yet, so the models are the ones of the app that is checked there. */
export const startAnotherApp = (): LocalGuided => ({ step: "app", app: "openai", typed: true });

/** On to the next step; Find and the other app's step need a ready app, Model needs a model. Anything else stays where it is. */
export function localNext(g: LocalGuided, probe: Probe | undefined): LocalGuided {
  if (g.step === "find" || g.step === "app") {
    return g.app !== undefined && readyApp(probe, g.app) !== undefined ? { ...g, step: "model" } : g;
  }
  if (g.step === "model") {
    return g.model !== undefined ? { ...g, step: "test" } : g;
  }
  return g;
}

/** Back one step (from the models of the other app, to where its address is typed; from there, to Find); from Find there is none (the sheet closes). */
export function localBack(g: LocalGuided): LocalGuided | undefined {
  if (g.step === "test") {
    return { ...g, step: "model" };
  }
  if (g.step === "model") {
    return g.typed === true ? { ...g, step: "app" } : { step: "find" };
  }
  return g.step === "app" ? { step: "find" } : undefined;
}

/** The app as the probe found it, only when it is ready to be used. */
export function readyApp(probe: Probe | undefined, app: LocalKind): ProbeApp | undefined {
  const found = probe?.ok === true ? probe.apps.find((a) => a.app === app) : undefined;
  return found?.state === "ready" && found.models.length > 0 ? found : undefined;
}

/** The app the sheet starts on: the one already chosen if still ready, else the first ready. */
export function standingApp(probe: Probe | undefined, chosen: LocalKind | undefined): LocalKind | undefined {
  if (probe?.ok !== true) {
    return undefined;
  }
  if (chosen !== undefined && readyApp(probe, chosen) !== undefined) {
    return chosen;
  }
  return probe.apps.find((a) => a.state === "ready" && a.models.length > 0)?.app;
}

/** The model the list starts on: the one chosen if the app still lists it, else the one already loaded, else the first. */
export function standingLocalModel(app: ProbeApp | undefined, chosen: string | undefined): string | undefined {
  if (app === undefined) {
    return undefined;
  }
  if (chosen !== undefined && app.models.some((m) => m.id === chosen)) {
    return chosen;
  }
  return (app.models.find((m) => m.loaded) ?? app.models[0])?.id;
}

/**
 * What stands on the sheet's route: the probe it reads (the check of the typed address on the route of "Use another app", this computer's otherwise), the app and the model
 * that stand on it, and the address and key that go with Test and Use. The address follows the route, never the kind of app: an Ollama or an LM Studio at a typed address
 * keeps it, and this computer's own apps are never read in its place.
 */
export function standingRoute(
  g: LocalGuided,
  probe: Probe | undefined,
  checked: CheckedApp,
  typed: { readonly address: string; readonly key: string },
): { readonly seen: Probe | undefined; readonly app: LocalKind | undefined; readonly model: string | undefined; readonly typedApp: TypedApp | undefined } {
  const seen = g.typed === true ? probeOfChecked(checked) : probe;
  const app = standingApp(seen, g.app);
  const found = app === undefined ? undefined : readyApp(seen, app);
  return {
    seen,
    app,
    model: standingLocalModel(found, g.model),
    typedApp: g.typed === true && app !== undefined ? { address: typed.address.trim(), key: typed.key.trim() } : undefined,
  };
}

// ---- step 1: Find ----

/** Where Find stands, from the probe: still looking (no answer yet), at least one app ready, an app found with nothing usable, or nothing at all. */
export type FindState = "looking" | "ready" | "attention" | "nothing";

export function findState(probe: Probe | undefined): FindState {
  if (probe === undefined) {
    return "looking";
  }
  if (!probe.ok) {
    return "nothing";
  }
  if (probe.apps.some((a) => a.state === "ready" && a.models.length > 0)) {
    return "ready";
  }
  return probe.apps.some((a) => a.state !== "not_installed") ? "attention" : "nothing";
}

/**
 * The line under Find's result, which says what Sylo is doing now: looking, before the first answer; and, once an answer is in that shows no app ready (nothing
 * found, or an app with nothing to use), that it looks again by itself every few seconds. Never "looking" under a result already in.
 */
export function findFooter(state: FindState): { readonly state: "wait"; readonly text: string } | undefined {
  switch (state) {
    case "looking":
      return { state: "wait", text: t`Looking on this computer…` };
    case "nothing":
    case "attention":
      return { state: "wait", text: t`Checking again every few seconds` };
    default:
      return undefined;
  }
}

/** One app's line under its name in the Find list. */
export function appLine(a: ProbeApp): string {
  switch (a.state) {
    case "ready":
      return plural(a.models.length, { one: "# model Sylo can use", other: "# models Sylo can use" });
    case "server_off":
      return SERVER_OFF_HINT()[a.app];
    case "no_models":
      return t`No models yet`;
    default:
      return t`Not found on this computer`;
  }
}

/** The apps to list at Find: those found, in a fixed order (Ollama, then LM Studio). */
export function foundApps(probe: Probe | undefined): readonly ProbeApp[] {
  if (probe?.ok !== true) {
    return [];
  }
  return probe.apps.filter((a) => a.state !== "not_installed").sort((a, b) => (a.app === b.app ? 0 : a.app === "ollama" ? -1 : 1));
}

/** The apps to offer downloads for: those not installed (all of them, when nothing was found). */
export function missingApps(probe: Probe | undefined): readonly LocalApp[] {
  const found = new Set(foundApps(probe).map((a) => a.app));
  return (["ollama", "lmstudio"] as const).filter((a) => !found.has(a));
}

/** An app with no model at all (rule: one link to get one). */
export const needsModel = (a: ProbeApp): boolean => a.state === "no_models";

// ---- step 1, other app: an address typed here ----

/** The row at Find that opens it. */
export const ANOTHER_APP = () => ({ title: t`Use another app`, line: t`Any app that speaks the OpenAI format, at an address you type` }) as const;

/** What the address and key are for, under their fields. */
export const ADDRESS_HELP = () => t`On this computer or your home network, like localhost:8080 or 192.168.1.20:8080.`;
export const KEY_HELP = () =>
  t`Only if the app asks for one. Kept on this computer and sent only to that app, without encryption. After Check you see only its last four characters.`;

/** How much of an address is read back: all a person typed, cut at a sensible length. */
export const shortAddress = (address: string): string => {
  const typed = address.trim();
  return typed.length > 48 ? `${typed.slice(0, 47)}…` : typed;
};

/** A key as it is read back: never in full, only that one is set and how it ends (a short one only that it is set). */
export const keyHint = (key: string): string | undefined => {
  const k = key.trim();
  return k === "" ? undefined : k.length >= 12 ? `••••${k.slice(-4)}` : "••••";
};

/**
 * Why this computer would not take the address or reach an app there, in a line a person can act on (the desktop app's codes, `local_model_probe_address`). The
 * rule itself (a number address, no https, nothing public, the ports) is the desktop app's; these are only its words.
 */
export function addressWords(code: AddressFailure | UseRefusal): string {
  switch (code) {
    case "name":
      return t`Use the number address, like 192.168.1.20:8080, or localhost. A name isn’t used.`;
    case "https":
      return t`Use http, not https. Apps on this computer or your home network don’t use it.`;
    case "public":
      return t`Sylo only uses apps on this computer or your home network. That address is somewhere else.`;
    case "port":
      return t`That port isn’t one Sylo can use. On this computer, use 1024 or higher.`;
    case "port_needed":
      return t`Add the port the app listens on, like localhost:8080.`;
    case "invalid":
      return t`That address or key isn’t in a form Sylo can use. Check it for spaces.`;
    case "not_running":
      return t`Check that the app is open and that the address is right.`;
    case "not_model_app":
      return t`Something answered, but Sylo couldn’t list models from it. Check the address, the key if it asks for one, and that it speaks the OpenAI format.`;
    case "not_tested":
      return t`Test that model on this computer first, then use it.`;
    default:
      return t`This computer couldn’t check that. Try again.`;
  }
}

/** The line that heads a failed check: what happened, before how to put it right (`addressWords`). */
export function addressTitle(code: AddressFailure): string {
  switch (code) {
    case "not_running":
      return t`Nothing answered there`;
    case "not_model_app":
      return t`That isn’t an app Sylo can use`;
    case "unavailable":
      return t`The check didn’t finish`;
    case "invalid":
      return t`Sylo can’t use that address or key`;
    default:
      return t`Sylo can’t use that address`;
  }
}

/** Where "Use another app" stands, for its result line and button. */
export type CheckedApp =
  | { readonly state: "idle" }
  | { readonly state: "checking" }
  | { readonly state: "ok"; readonly app: ProbeApp }
  | { readonly state: "bad"; readonly code: AddressFailure };

/** The result of the check as the sheet shows it: a line of the Well, or nothing before one is asked for. */
export function checkedLine(checked: CheckedApp, address: string, key: string): CheckItem | undefined {
  switch (checked.state) {
    case "idle":
      return undefined;
    case "checking":
      return { state: "wait", text: t`Checking…` };
    case "bad":
      return { state: "bad", text: addressTitle(checked.code), sub: addressWords(checked.code) };
    default: {
      const n = checked.app.models.length;
      const hint = keyHint(key);
      const shown = shortAddress(address);
      const listed = plural(n, { one: "# model listed", other: "# models listed" });
      const ready = checked.app.state === "ready" && n > 0;
      if (!ready) {
        return { state: "warn", text: t`Reached ${shown}`, sub: t`It lists no models yet. Load one in the app, then check again.` };
      }
      return {
        state: "ok",
        text: t`Reached ${shown}`,
        sub: hint === undefined ? listed : t`${listed}, key ${hint}`,
      };
    }
  }
}

/** The check as the probe the later steps read: the one app at the address, so Model lists its models. */
export const probeOfChecked = (checked: CheckedApp): Probe | undefined =>
  checked.state === "ok" ? { ok: true, memoryBytes: 0, apps: [checked.app] } : undefined;

/** Whether the address, as typed, can be asked about at all. The rest is the desktop app's to refuse. */
export const canCheck = (address: string): boolean => address.trim() !== "";

/** What the sheet does with an address answer: the app it found, or the way it didn't. */
export const checkedOf = (answer: AddressProbe): CheckedApp => (answer.ok ? { state: "ok", app: answer.app } : { state: "bad", code: answer.code });

// ---- step 2: Model ----

/** A size in plain words: "18 GB", "850 MB". */
export function sizeWords(bytes: number): string {
  if (bytes < 1e9) {
    return `${Math.max(1, Math.round(bytes / 1e6))} MB`;
  }
  const gb = bytes / 1e9;
  return `${gb < 10 ? gb.toFixed(1).replace(/\.0$/, "") : Math.round(gb)} GB`;
}

/** One model in the list: its name, its size, and whether it is already loaded. */
export interface ModelItem {
  readonly id: string;
  readonly title: string;
  readonly line: string;
  readonly tag?: string;
}

export function modelItems(app: ProbeApp): readonly ModelItem[] {
  return [...app.models]
    .sort((a, b) => Number(b.loaded) - Number(a.loaded))
    .map((m: ProbeModel) => {
      const short = m.maxContext !== null && m.maxContext < LOCAL_CONTEXT;
      // an app that lists only names (any app at a typed address) says no size: the line is what it does say about room
      const size = m.sizeBytes > 0 ? sizeWords(m.sizeBytes) : undefined;
      return {
        id: m.id,
        title: localModelLabel(m.id, m.name),
        line:
          [size, short ? t`Short chats only` : size === undefined && m.maxContext !== null ? roomLine(m.maxContext) : undefined].filter(Boolean).join(" · ") ||
          t`Size not reported`,
        ...(m.loaded ? { tag: t`In use now` } : {}),
      };
    });
}

/** The one line of how many were left out and why, or undefined when none were. */
export function leftOutWords(app: ProbeApp): string | undefined {
  const { noTools, embedding, tooBig } = app.hidden;
  const tools = noTools + embedding;
  const n = tools + tooBig;
  if (n === 0) {
    return undefined;
  }
  if (tooBig === 0) {
    return plural(n, { one: "# more can’t use tools, so it isn’t shown.", other: "# more can’t use tools, so they aren’t shown." });
  }
  if (tools === 0) {
    return plural(n, { one: "# more is too big for this computer, so it isn’t shown.", other: "# more are too big for this computer, so they aren’t shown." });
  }
  const noToolsPart = t`${tools} can’t use tools`;
  const bigPart = plural(tooBig, { one: "# is too big for this computer", other: "# are too big for this computer" });
  return t`${n} more aren’t shown: ${noToolsPart} and ${bigPart}.`;
}

/** Under the models of an app at a typed address, which lists them all: it doesn't say which use tools, the test does. */
export const OTHER_APP_MODELS_NOTE = () => t`This app doesn’t say which models use tools. The next step tests the one you pick.`;

// ---- step 3: Test ----

export type CheckState = "ok" | "warn" | "wait" | "bad";

/** One line of the test: a check, a spinner or a warning, with its words. */
export interface CheckItem {
  readonly state: CheckState;
  readonly text: string;
  readonly sub?: string;
}

/** The note under the lines: what is wrong and the way out. */
export interface TestNotice {
  readonly tone: "warn" | "bad";
  readonly title: string;
  readonly body: string;
  /** The better pick's id, when the call named one: the notice offers it. */
  readonly pick?: string;
  /** What the notice's button does besides picking: go back to the models, or test again. */
  readonly after?: "models" | "again";
}

export interface TestView {
  readonly lines: readonly CheckItem[];
  readonly notice?: TestNotice;
  /** Whether "Use this model" may be pressed (a slow model may; one that can't do the work may not). */
  readonly canUse: boolean;
  readonly running: boolean;
}

/** The time to the first words, in plain words. */
export function firstWordsWords(ms: number): string {
  if (ms < 1000) {
    return t`under a second`;
  }
  const s = ms / 1000;
  return s < 10 ? `${s.toFixed(1)} s` : `${Math.round(s)} s`;
}

/** The speed, in words a second (about three quarters of a word to a token). */
export function speedWords(tokensPerSecond: number): string {
  const words = tokensPerSecond * 0.75;
  if (words < 1) {
    return t`less than a word a second`;
  }
  const rounded = Math.round(words);
  return plural(rounded, { one: "about # word a second", other: "about # words a second" });
}

/** The first words and the speed as one line: "First words in 2.4 s, then about 45 words a second". */
export function paceLine(answer: { readonly firstWordsMs?: number; readonly tokensPerSecond?: number }): string | undefined {
  const took = answer.firstWordsMs === undefined ? "" : firstWordsWords(answer.firstWordsMs);
  const first = answer.firstWordsMs === undefined ? undefined : t`First words in ${took}`;
  const speed = answer.tokensPerSecond === undefined ? undefined : speedWords(answer.tokensPerSecond);
  if (first !== undefined && speed !== undefined) {
    return t`${first}, then ${speed}`;
  }
  return first ?? (speed === undefined ? undefined : `${speed[0]?.toUpperCase()}${speed.slice(1)}`);
}

/** The test as the sheet shows it, from the model and app chosen and what the call said (undefined while it runs). */
export function testView(input: {
  readonly app: LocalKind;
  readonly model: string;
  readonly answer: TestAnswer | undefined;
  readonly names?: Readonly<Record<string, string>>;
}): TestView {
  const who = whoIs(input.app);
  const mid = whoIs(input.app, false);
  const label = localModelLabel(input.model, input.names?.[input.model]);
  const { answer } = input;
  if (answer === undefined) {
    return {
      running: true,
      canUse: false,
      lines: [{ state: "wait", text: t`Asking ${label}…`, sub: t`A first reply can take a minute while the model loads.` }],
    };
  }
  if (!answer.ok) {
    return {
      running: false,
      canUse: false,
      lines: [{ state: "bad", text: t`The test didn’t finish` }],
      notice: { tone: "warn", title: t`The test didn’t finish`, body: t`Check that ${mid} is open, then test again.`, after: "again" },
    };
  }
  const pace = paceLine(answer);
  const asked = thousands(answer.context ?? LOCAL_CONTEXT);
  const reached: CheckItem = { state: "ok", text: t`Reached ${mid}` };
  switch (answer.verdict) {
    case "passed":
      return {
        running: false,
        canUse: true,
        lines: [
          reached,
          { state: "ok", text: t`${label} answered`, ...(pace === undefined ? {} : { sub: pace }) },
          { state: "ok", text: t`Used a tool and read its answer` },
          { state: "ok", text: t`Room for a long chat`, sub: t`Sylo asks ${mid} for ${asked}, and it has it` },
        ],
      };
    case "too_slow": {
      const better = answer.betterPick === undefined ? undefined : localModelLabel(answer.betterPick, input.names?.[answer.betterPick]);
      return {
        running: false,
        canUse: true,
        lines: [
          reached,
          { state: "warn", text: t`${label} answered slowly`, ...(pace === undefined ? {} : { sub: pace }) },
          ...(answer.usedTool === true ? [{ state: "ok" as const, text: t`Used a tool and read its answer` }] : []),
        ],
        notice: {
          tone: "warn",
          title: t`Too slow on this computer`,
          body: better === undefined ? t`A reply would take a minute or more.` : t`A reply would take a minute or more. ${better} may be quicker here.`,
          ...(answer.betterPick === undefined ? {} : { pick: answer.betterPick }),
        },
      };
    }
    case "context_short":
      return {
        running: false,
        canUse: false,
        lines: [reached, { state: "ok", text: t`${label} answered` }, { state: "warn", text: t`Not enough room for a long chat` }],
        notice: {
          tone: "warn",
          title: t`Not enough room for a long chat`,
          body: t`${who} keeps room for only a short chat with this model. Pick another model.`,
          after: "models",
        },
      };
    case "no_tool":
      return {
        running: false,
        canUse: false,
        lines: [reached, { state: "ok", text: t`${label} answered` }, { state: "warn", text: t`Didn’t use the tool` }],
        notice: {
          tone: "bad",
          title: t`That model can’t use tools`,
          body:
            input.app === "openai"
              ? t`Sylo needs that to do things for you. Some apps need tool use turned on when they start. Turn it on, or pick another model.`
              : t`Sylo needs that to do things for you. Pick another model.`,
          after: "models",
        },
      };
    case "not_running":
      return {
        running: false,
        canUse: false,
        lines: [{ state: "bad", text: t`${who} isn’t running` }],
        notice: { tone: "warn", title: t`${who} isn’t running`, body: t`Open ${mid}, then test again.`, after: "again" },
      };
    case "model_missing":
      return {
        running: false,
        canUse: false,
        lines: [reached, { state: "bad", text: t`${label} isn’t in ${mid} any more` }],
        notice: { tone: "bad", title: t`That model is gone`, body: t`${who} no longer has it. Pick another model.`, after: "models" },
      };
    default:
      return {
        running: false,
        canUse: false,
        lines: [{ state: "bad", text: t`The test didn’t finish` }],
        notice: { tone: "warn", title: t`The test didn’t finish`, body: t`Try again, or pick another model.`, after: "again" },
      };
  }
}

/** Why a choice wasn't taken, in a line (the desktop's `local_model_use`). */
export function refusedUseWords(code: UseRefusal, app: LocalKind): string {
  if (code === "not_running") {
    const appLabel = LOCAL_APP_NAMES[app];
    return app === "openai" ? addressWords("not_running") : t`${appLabel} isn’t running. Open it, then try again.`;
  }
  if (code === "unavailable") {
    return t`This computer couldn’t save that choice. Try again.`;
  }
  return addressWords(code);
}

/** The sheet's title for each step. */
export const LOCAL_TITLE = () => t`Use a model on this computer`;

/** Whether a provider's row belongs to the local model. */
export const isLocalRow = (provider: ModelProvider): boolean => provider === "local";
