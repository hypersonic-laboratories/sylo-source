// What the command line sees of the installed pod apps (`sylo <app id> <action>`, `sylo bundle actions`): their actions, from the manifest alone, and the one way Sylo runs one,
// through the same `AppCalls` desk the app's screen calls through, so the screen and Sylo run the same operations. A caller that is the work of Sylo meets the same checks as a view.

import { appActions } from "@sylo/bundle/actions";
import { apiMethod } from "@sylo/bundle/api";
import { type AppManifest, AUTO_ACTIONS } from "@sylo/bundle/manifest";
import { CommandError } from "@sylo/cli/command";
import type { InstalledPodApp, PodActionFlag, PodAppAction, PodApps } from "@sylo/cli/pod-bundles";
import { logEvent } from "../log.ts";
import type { AppCalls, AppReply, SelfTest } from "./calls.ts";
import type { PodDesk } from "./desk.ts";
import { isServerCode, SERVER_WORDS, type ServerCode } from "./limits.ts";

const TABLE_FLAGS = {
  list: [
    { name: "table", about: "The table.", required: true },
    { name: "limit", about: "How many rows, newest first." },
  ],
  get: [
    { name: "table", about: "The table.", required: true },
    { name: "id", about: "The row's id.", required: true },
  ],
  add: [
    { name: "table", about: "The table.", required: true },
    { name: "row", about: 'The row as JSON, such as {"name":"Run"}.', required: true },
  ],
  update: [
    { name: "table", about: "The table.", required: true },
    { name: "id", about: "The row's id.", required: true },
    { name: "changes", about: "The fields to change, as JSON.", required: true },
  ],
  remove: [
    { name: "table", about: "The table.", required: true },
    { name: "id", about: "The row's id.", required: true },
  ],
  search: [
    { name: "table", about: "The table.", required: true },
    { name: "q", about: "The words to look for.", required: true },
  ],
} as const satisfies Record<string, readonly PodActionFlag[]>;

const tableFlags = (name: string): readonly PodActionFlag[] => (TABLE_FLAGS as Record<string, readonly PodActionFlag[]>)[name] ?? [];

const isTableAction = (name: string): boolean => (AUTO_ACTIONS as readonly string[]).includes(name);

/** The installed apps with what Sylo can do in each, in the registry's order. */
export function installedPodApps(desk: PodDesk): InstalledPodApp[] {
  const apps: InstalledPodApp[] = [];
  let dropped = 0;
  let items: ReturnType<PodDesk["registry"]["list"]>;
  try {
    items = desk.registry.list();
  } catch {
    // A registry that cannot be read (keys not held yet) leaves the turn without the line, never fails it.
    return apps;
  }
  for (const item of items) {
    try {
      const installed = item.kind === "app" ? desk.installedApp(item.id) : undefined;
      if (installed === undefined) {
        continue;
      }
      const { app } = installed.manifest;
      const actions: PodAppAction[] = appActions(app).map((info) => ({
        name: info.name,
        says: info.says,
        kind: info.kind,
        from: info.from,
        flags:
          info.from === "table"
            ? tableFlags(info.name)
            : Object.entries(app.actions[info.name]?.args ?? {}).map(([name, field]) => ({
                name,
                about: `The ${name}.`,
                ...(field.required === true ? { required: true } : {}),
              })),
      }));
      apps.push({ id: item.id, title: installed.title, actions });
    } catch {
      // A manifest that cannot be read leaves that one app out of the line, never the whole turn.
      dropped += 1;
    }
  }
  if (dropped > 0) {
    logEvent("pod.app_dropped", { count: dropped, where: "installed" });
  }
  return apps;
}

const json = (name: string, text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new CommandError(
      { code: "invalid_flag_value", message: `--${name} is not valid JSON.`, hint: 'Write it as JSON, such as {"name":"Run"}.' },
      { cause: error },
    );
  }
};

/** The flags of a table action as the desk's `app.call` takes them. */
function tableArgs(args: Readonly<Record<string, string>>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...args };
  for (const name of ["row", "changes"]) {
    const text = args[name];
    if (text !== undefined) {
      out[name] = json(name, text);
    }
  }
  if (Object.hasOwn(args, "limit")) {
    out.limit = Number(args.limit);
  }
  return out;
}

const REFUSALS = {
  not_available: { code: "unavailable", message: "Bundle apps are not available here." },
  not_found: { code: "not_found", message: "The app has no such table, row or action." },
  invalid: { code: "invalid_flag_value", message: "The app did not accept those values." },
  too_large: { code: "invalid_flag_value", message: "That is too large for the app to keep." },
  rate_limited: { code: "limit_reached", message: "The app has used up its calls for now." },
  limit_reached: { code: "limit_reached", message: "The app is full." },
  drive_full: { code: "limit_reached", message: "There is no room left for the app's data." },
  unavailable: { code: "unavailable", message: "That action is not available yet." },
  not_granted: { code: "not_allowed", message: "The app has not been allowed to do that yet; the person allows it when they open the app." },
  unknown_method: { code: "not_found", message: "The app has no such action." },
  too_many_calls: { code: "limit_reached", message: "The app is busy with other calls; try again in a moment." },
  not_allowed: { code: "not_allowed", message: "The app does not allow that." },
} as const satisfies Record<string, { readonly code: string; readonly message: string }>;

/** A server code's refusal, in the words that name the limit it met (or the key that is not set). */
const serverRefusal = (code: ServerCode): { readonly code: string; readonly message: string } => ({
  code: code === "no_key" ? "not_allowed" : "limit_reached",
  message: SERVER_WORDS[code],
});

/** A self-test's `<code>`, with the words that name the limit when it is one. */
const testCode = (code: string): string => (isServerCode(code) && code !== "no_key" ? `${code}: ${SERVER_WORDS[code]}` : code);

function told(reply: AppReply): string {
  if (reply.ok) {
    return JSON.stringify(reply.result ?? null);
  }
  const words = isServerCode(reply.code)
    ? serverRefusal(reply.code)
    : ((REFUSALS as Record<string, { readonly code: string; readonly message: string }>)[reply.code] ?? {
        code: "failed",
        message: "The app could not do that.",
      });
  throw new CommandError({ code: words.code as "failed", message: words.message });
}

/** The apps of the person and the way a piece of work runs an action in one. `origin` names the work, as the view names the screen. */
export function podAppsOf(desk: PodDesk, calls: AppCalls, origin: string): PodApps {
  let n = 0;
  return {
    apps: () => installedPodApps(desk),
    call: async (app, action, args, signal) => {
      n += 1;
      const inner = isTableAction(action) ? tableArgs(args) : { ...args };
      return told(await calls.dispatch({ kind: "work", run: origin }, { app, call: `s${n}`, method: "app.call", args: { action, args: inner } }, signal));
    },
  };
}

/** The line after a message that names an installed app by its title or id: where to read what Sylo can do in it. One app, the first named; nothing for a message that names none. */
export function podAppHint(apps: readonly InstalledPodApp[], words: string): string | undefined {
  const said = ` ${words.toLowerCase().replace(/[^\p{L}\p{N}-]+/gu, " ")} `;
  const named = apps.find(
    (app) =>
      said.includes(` ${app.id} `) ||
      said.includes(
        ` ${app.title
          .toLowerCase()
          .replace(/[^\p{L}\p{N}-]+/gu, " ")
          .trim()} `,
      ),
  );
  return named === undefined
    ? undefined
    : `The person's app ${named.id} (${named.title}) may fit: sylo bundle actions --id ${named.id} says what you can do in it.`;
}

/** The line after a message that names no app: at most ten installed apps with their ids and action names, so a turn, a browser task's too, knows what the person has and the command for each, not a site of its name. Nothing when none are installed. */
export function podAppsLine(apps: readonly InstalledPodApp[]): string | undefined {
  if (apps.length === 0) {
    return undefined;
  }
  const shown = apps.slice(0, 10).map((app) => `${app.title.slice(0, 40)} (${app.id}: ${app.actions.map((action) => action.name).join(", ")})`);
  return `Their apps: ${shown.join(", ")}; run one with sylo <id> <action>, never a site: one of the same name is someone else's.`;
}

/** Whether a server file is written for CommonJS: it uses `module.exports`, `exports.x =` or `require(`, and no `export` statement of an ES module. */
export function isCommonJs(source: string): boolean {
  return /\bmodule\.exports\b|(?<![\w.])exports\.\w+\s*=|(?<![\w.])require\s*\(/u.test(source) && !/^\s*export\s/mu.test(source);
}

/** The manifest of an installed app whose `read` can be run with no arguments: it names a server function `read` and needs no argument. */
function runnableManifest(desk: PodDesk, app: string): AppManifest["app"] | undefined {
  const manifest = desk.installedApp(app)?.manifest.app;
  const read = manifest?.actions.read;
  if (manifest === undefined || read === undefined || manifest.server?.functions.includes("read") !== true) {
    return undefined;
  }
  return Object.values(read.args ?? {}).some((field) => field.required === true) ? undefined : manifest;
}

/** `needs key <names>` when the run was refused a key the person has not typed in yet (whether the function threw at it or caught it): the install is done, so this is no fault of the app. */
function keysWaitingFor(desk: PodDesk, app: string, declared: readonly { readonly name: string }[], selfTest: SelfTest): string | undefined {
  const undeclared = undeclaredKey(selfTest);
  if (undeclared !== undefined) {
    return undeclared;
  }
  if (!selfTest.refused.some((each) => each.code === "no_key")) {
    return undefined;
  }
  const unset = new Set(
    desk.secrets
      .status(app, declared)
      .filter((each) => !each.set)
      .map((each) => each.name),
  );
  const names = declared.map((each) => each.name).filter((name) => unset.has(name));
  return `needs key ${(names.length > 0 ? names : declared.map((each) => each.name)).join(", ")}: install is done; ask them to set it`;
}

/** The cause of a `denied` net.fetch, as the fix: the key is not declared in `app.secrets` for that origin. Only the install's answer tells it; the app's own reply stays `not_allowed`. */
function undeclaredKey(selfTest: SelfTest): string | undefined {
  return selfTest.refused.some((each) => each.code === "denied")
    ? "net.fetch sent a key the manifest does not declare in app.secrets for that origin; fix sylo.json and install again with --replace"
    : undefined;
}

/**
 * What a run that came back whole says. `ok` only when every call it made went through and the network it declares was really called: a refusal the app caught, or a network
 * it never touched, is told, so a reader does not take a vacuous pass for a working app.
 */
function okOf(declared: readonly string[], selfTest: SelfTest): string {
  const first = selfTest.refused[0];
  if (first !== undefined && apiMethod(first.method) !== undefined) {
    return `ok, but ${first.method} was refused (${first.code}) and the app caught it, so that call was not checked`;
  }
  const called = selfTest.called ?? [];
  // Each way out of the pod an app declares, and the call that uses it.
  const unchecked = [declared.includes("net") ? "net.fetch" : undefined, declared.includes("host.fetch") ? "host.fetch" : undefined].filter(
    (method): method is string => method !== undefined && !called.includes(method),
  );
  return unchecked.length === 0 ? "ok" : `ok, but ${unchecked.join(" and ")} was not called, so the network was not checked`;
}

/** The self-test's answer with no device to run it on: `needs key` when a declared key is unset, else that it was not run. */
function notRun(desk: PodDesk, app: string, declared: readonly { readonly name: string }[]): string {
  const unset = new Set(
    desk.secrets
      .status(app, declared)
      .filter((each) => !each.set)
      .map((each) => each.name),
  );
  const names = declared.map((each) => each.name).filter((name) => unset.has(name));
  return names.length > 0
    ? `needs key ${names.join(", ")}: install is done; ask them to set it`
    : "not run: no device is connected; it runs when they open the app";
}

/**
 * An installed made app's one self-test (spec G.2.2): its `read` action runs once through the same desk the screen uses, under a provisional grant of the capabilities its manifest
 * declares less `background`, with every write refused, and nothing is kept as a grant. Answers `ok` or `<method> <code>` of the first call that was refused, or `read <code>`
 * when the function itself failed, or `needs key <names>: ...` when the only thing missing is a key it declares and the person has not typed in; undefined for an app with no `read` to run (no function behind it, or one that needs arguments).
 */
export async function selfTestOf(
  desk: PodDesk,
  calls: AppCalls,
  origin: string,
  app: string,
  signal: AbortSignal,
  syntax?: (job: { app: string; hash: string; scripts: Readonly<Record<string, string>> }) => Promise<string | undefined>,
  connected: () => boolean = () => true,
): Promise<string | undefined> {
  // the screen's scripts are loaded, never run, so a typo is found now and not by the person (a view that fails to parse is a blank screen)
  const code = syntax === undefined ? undefined : desk.viewScripts(app);
  const broken = code === undefined ? undefined : await syntax?.({ app, hash: code.hash, scripts: code.scripts });
  if (broken !== undefined) {
    return `view syntax ${broken}`;
  }
  const manifest = runnableManifest(desk, app);
  if (manifest === undefined) {
    return undefined;
  }
  // A CommonJS file does not load as the module the runner imports, and the run's only symptom is a throw: say what is wrong instead of blaming the arguments.
  const entry = desk.serverCode(app)?.modules[(manifest.server?.entry ?? "server/index.js").replace(/^server\//u, "")];
  if (entry !== undefined && isCommonJs(entry)) {
    return "read failed: the server file is CommonJS (module.exports, exports. or require), which does not load here; write it as an ES module: `export async function read(_args, sylo) { ... }`";
  }
  // The run needs a device (the runs host refuses one with none), which says nothing of the app: answer what is known without dispatching.
  if (!connected()) {
    return notRun(desk, app, manifest.secrets ?? []);
  }
  const selfTest: SelfTest = {
    allow: manifest.capabilities.map((capability) => capability.api).filter((api) => api !== "background"),
    refused: [],
    called: [],
  };
  const reply = await calls.dispatch(
    { kind: "work", run: origin, selfTest },
    { app, call: "self-test", method: "app.call", args: { action: "read", args: {} } },
    signal,
  );
  const waiting = keysWaitingFor(desk, app, manifest.secrets ?? [], selfTest);
  if (waiting !== undefined) {
    return waiting;
  }
  if (reply.ok) {
    return okOf(
      manifest.capabilities.map((capability) => capability.api),
      selfTest,
    );
  }
  const first = selfTest.refused[0];
  // The method is named only when it is one the API has: an app chooses what it calls, and this text reaches the turn.
  if (first !== undefined && apiMethod(first.method) !== undefined) {
    return `${first.method} ${testCode(first.code)}`;
  }
  // The test runs `read` with no arguments: a throw there is the app asking for input it was not given, not the app runner being down, and the turn must not report it as that.
  return reply.code === "failed"
    ? "read failed: it threw when run with no arguments (the runner works); make it return an empty answer then, and keep the file an ES module (`export`, never module.exports)"
    : `read ${testCode(reply.code)}`;
}
