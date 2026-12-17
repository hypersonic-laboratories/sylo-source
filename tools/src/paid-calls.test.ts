// Every call that costs money goes through the metered layer, where the account's day is asked first and charged after (apps/edge/src/account-spend.ts),
// and each paid call a model, search or picture makes is counted by its feature as well. This check is how that stays true: a paid API is named only
// in the layers that own it, and every place that builds a model or a search for a turn, a run or a desk hands it the account's guard.
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { sparksCategories } from "@sylo/protocol/client/frames";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const SKIPPED_DIRS = new Set(["node_modules", "dist", ".git", "target", ".wrangler", "coverage"]);

function sources(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIPPED_DIRS.has(entry.name)) {
      continue;
    }
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...sources(path));
    } else if (/\.(?:ts|tsx|mts|mjs|js)$/.test(entry.name) && !/\.test\.|\.d\.ts$|\.config\.|\.fixture\./.test(entry.name)) {
      found.push(path);
    }
  }
  return found;
}

/** Product source: what ships in an app, a Worker or a package. Tools and tests are not part of it. */
function productSources(): string[] {
  return ["apps", "packages"].flatMap((top) =>
    readdirSync(join(ROOT, top), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .flatMap((entry) => sources(join(ROOT, top, entry.name))),
  );
}

// A paid provider named by its address, or the model layer's own configuration (the key, the address it is sent to, the request's path). Composio's
// API and its key are named only by the connectors' Composio adapter, which is also the only code that reads the key.
const PAID =
  /createModelStreamFn|postChatRequest|buildChatRequest|openrouter\.ai|api\.openuncensored\.com|UNCENSORED_MODEL_ID|UNCENSORED_API_KEY|api\.exa\.ai|\bexa\.ai\b|fal\.run|\bfal\.ai\b|api\.openai\.com|api\.anthropic\.com|generativelanguage\.googleapis\.com|api\.perplexity\.ai|chat\/completions|OPENROUTER_API_KEY|MODEL_BASE_URL|chatCompletionsUrl|email\/sending|api\.telnyx\.com|TELNYX_API_KEY|backend\.composio\.dev|COMPOSIO_API_KEY|places\.googleapis\.com|routes\.googleapis\.com|maps\.googleapis\.com|aeroapi\.flightaware\.com|GOOGLE_MAPS_API_KEY|AEROAPI_KEY|photon\.komoot\.io|GEOCODER_URL|places-api\.foursquare\.com|FOURSQUARE_API_KEY|api\.elevenlabs\.io|ELEVENLABS_API_KEY/;

/** The files that own a paid API, and why. Anything else naming one is a paid call outside the metered layer. */
const OWNERS: Readonly<Record<string, string>> = {
  "apps/edge/src/model/": "the model and search layer: the only code that sends a model or search request",
  "apps/edge/src/turn-host.ts": "builds the model for each purpose, with the account's guard",
  "apps/app/src/features/settings/model-settings.ts": "links only: where a person gets a key from each provider; it sends nothing",
  "apps/api/src/auth/email.ts": "sends the sign-in email, behind the edition's code-send limits (the open edition's in apps/api/src/auth/open-send-limits.ts)",
  "apps/edge/src/phone/": "the phone line: calls, lookups and voice clones at Telnyx, metered by its callers with the account's day and the call meter",
  "apps/extension/test/real-edge/":
    "the real-edge rig, which runs only on a Hyperfleet worker: its model stub answers the edge's model requests itself and sends none to a provider",
  "apps/home/src/test-runtime.ts":
    "the home's test rig: its stand-in model app answers the runtime's local-model requests itself, on a loopback port, and sends none to a provider",
  "packages/bundle/examples/usage-direct/":
    "an example app's own code: reads the person's own plan usage with their own sign-in through the app's net capability; Sylo pays nothing and no Sylo key reaches it",
  "packages/loop/src/prompt-text.ts":
    "generated prompt text: the create-an-app guide quotes the hosts of the usage example, an app's own server calls on the person's sign-in, which no code here sends",
  "apps/keys/e2e/locked-stack.mjs":
    "the Locked browser e2e: starts a local edge with a placeholder model key so it boots; no model request is made or sent anywhere",
  "apps/hub/src/submit/audit.ts":
    "the Hub submission audit: no person or account behind it, so no account guard; its own key, a day budget of $5, a count per owner and a size cap are checked before each call and its cost is booked to its own ledger",
  "apps/hub/src/bot/main.ts":
    "the Hub bot's wiring: names the audit's own key (read from the unit's credentials) only to hand it to the metered audit in apps/hub/src/submit/audit.ts, which makes the call and keeps the ledger",
  "packages/connectors/src/catalogue-rows.ts": "data: the Composio catalogue's rows name toolkits (some are paid providers) and send nothing",
  "apps/edge/src/connectors/composio/": "the Composio adapter: every connector call through Composio, with the account's guard and the person's caps",
  "apps/selfhost/src/variables.ts":
    "configuration only: the server image's mapping names OPENROUTER_API_KEY as the person's setting it hands to the edge's environment; it sends nothing, and every model call is the edge's, through its metered layer",
  "apps/selfhost/src/edge-settings.ts":
    "configuration only: the server image's build names MODEL_BASE_URL as one of production's settings it carries into the edge's configuration; it sends nothing",
  "apps/selfhost/src/trials.ts":
    "a trial rig, not in the image: hands the model key to the server's container by name; its model trials send a turn through that server's edge, which meters it, and no request to a provider of its own",
  "apps/selfhost/src/model-stand-in.ts":
    "a trial rig, not in the image: the walk's stand-in for the model provider answers the edge's model requests itself, on a Docker network of the trial's own, and sends none to a provider",
};

function owned(path: string): boolean {
  return Object.keys(OWNERS).some((owner) => (owner.endsWith("/") ? path.startsWith(owner) : path === owner));
}

describe("paid calls", () => {
  it("are made only in the layers that meter them", () => {
    const outside = productSources()
      .map((path) => relative(ROOT, path))
      .filter((path) => !owned(path))
      .filter((path) => PAID.test(readFileSync(join(ROOT, path), "utf8")));
    expect(outside, "a paid API is named outside the metered layer; route the call through apps/edge/src/model and the account's guard").toEqual([]);
  });

  it("see the places, routes and flight-status providers named outside the model layer, and own them there", () => {
    for (const named of [
      "fetch('https://places.googleapis.com/v1/places:searchText')",
      "fetch('https://routes.googleapis.com/directions/v2:computeRoutes')",
      "fetch('https://maps.googleapis.com/maps/api/geocode/json')",
      "fetch('https://aeroapi.flightaware.com/aeroapi/flights/BA1')",
      "fetch('https://places-api.foursquare.com/places/search')",
      "env.FOURSQUARE_API_KEY",
      "env.GOOGLE_MAPS_API_KEY",
      "env.AEROAPI_KEY",
    ]) {
      expect(PAID.test(named), named).toBe(true);
      expect(owned("apps/edge/src/cli/places.ts"), named).toBe(false);
      expect(owned("apps/edge/src/model/places.ts"), named).toBe(true);
    }
  });

  it("see the Uncensored provider, its model and its key named outside the model layer, and own them there", () => {
    for (const named of ["fetch('https://api.openuncensored.com/v1/chat/completions')", "env.UNCENSORED_MODEL_ID", "env.UNCENSORED_API_KEY"]) {
      expect(PAID.test(named), named).toBe(true);
      expect(owned("apps/edge/src/sylo.ts"), named).toBe(false);
      expect(owned("apps/edge/src/model/uncensored.ts"), named).toBe(true);
    }
  });

  it("see the geocoder named outside the model layer, and own it there", () => {
    // biome-ignore lint/security/noSecrets: an address, which only looks random.
    for (const named of ["fetch('https://photon.komoot.io/api/?q=1+Main+St')", "env.GEOCODER_URL"]) {
      expect(PAID.test(named), named).toBe(true);
      expect(owned("apps/edge/src/sylo.ts"), named).toBe(false);
      expect(owned("apps/app/src/features/chat/ui/UiMap.tsx"), named).toBe(false);
      expect(owned("apps/edge/src/model/geocode.ts"), named).toBe(true);
    }
  });

  it("see the server image name the model key and address, and own them only as settings it hands to the edge, with no request of its own", () => {
    for (const named of ["OPENROUTER_API_KEY: settings.openrouterKey", '"MODEL_BASE_URL"']) {
      expect(PAID.test(named), named).toBe(true);
      expect(owned("apps/selfhost/src/start.ts"), named).toBe(false);
      expect(owned("apps/selfhost/src/variables.ts"), named).toBe(true);
    }
    // The image's files build no request to a provider: no provider's address, no completions path, no model request. The walk's stand-in answers
    // those requests instead, and the Dockerfile leaves it out of the image (dockerfile.test.ts).
    for (const path of sources(join(ROOT, "apps/selfhost/src")).filter((file) => !file.endsWith("model-stand-in.ts"))) {
      expect(readFileSync(path, "utf8"), relative(ROOT, path)).not.toMatch(
        /openrouter\.ai|chat\/completions|chatCompletionsUrl|createModelStreamFn|postChatRequest|buildChatRequest/,
      );
    }
  });

  it("have every owner still exist, so this list never goes stale", () => {
    const all = productSources().map((path) => relative(ROOT, path));
    for (const owner of Object.keys(OWNERS)) {
      expect(
        all.some((path) => (owner.endsWith("/") ? path.startsWith(owner) : path === owner)),
        owner,
      ).toBe(true);
    }
  });
});

// The builders of a paid call, and which argument (from 0) is the account's guard.
const BUILDERS: Readonly<Record<string, number>> = {
  turnModel: 3,
  labelModel: 3,
  toolModel: 3,
  searchFromEnv: 3,
  pictureMakerFromEnv: 3,
  videoMakerFromEnv: 3,
  musicMakerFromEnv: 3,
  transcriberFromEnv: 3,
  embedderFromEnv: 3,
  pictureJudgeFromEnv: 2,
  // The filter: the check of an item another person sent, on the check's own guard (`AccountSpend.safetyGuard`), which takes only that guard's type.
  safetyJudgeFromEnv: 2,
  composioFromEnv: 2,
  gatewayChatFromEnv: 3,
};

/** A call that only asks whether a model is configured, `turnModel(...) !== undefined`, sends nothing and needs no guard. */
function isConfigurationCheck(call: ts.CallExpression): boolean {
  const { parent } = call;
  return (
    ts.isBinaryExpression(parent) &&
    parent.left === call &&
    (parent.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken || parent.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken) &&
    ts.isIdentifier(parent.right) &&
    parent.right.text === "undefined"
  );
}

/** Why a builder's name, where it stands, can't be followed: it is neither called, imported under its own name, nor defined. */
function strayUse(node: ts.Node): string | undefined {
  if (!ts.isIdentifier(node) || !Object.hasOwn(BUILDERS, node.text)) {
    return undefined;
  }
  const { parent } = node;
  const isCallee = ts.isCallExpression(parent) && parent.expression === node;
  const isImport = ts.isImportSpecifier(parent) && parent.propertyName === undefined;
  const isDefinition = ts.isFunctionDeclaration(parent) && parent.name === node;
  return isCallee || isImport || isDefinition ? undefined : `${node.text} is used other than as a call, which this check cannot follow`;
}

/** Why a call to a builder doesn't hand over the account's guard. */
function unguarded(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !Object.hasOwn(BUILDERS, node.expression.text)) {
    return undefined;
  }
  const name = node.expression.text;
  const given = node.arguments[BUILDERS[name] ?? 0];
  if (given === undefined) {
    return `${name} is called without the account's guard`;
  }
  const none = ts.isIdentifier(given) && given.text === "undefined";
  return none && !isConfigurationCheck(node) ? `${name} is called with no guard, and does more than check that it is configured` : undefined;
}

function problemsIn(path: string): string[] {
  const file = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    for (const what of [strayUse(node), unguarded(node)]) {
      if (what !== undefined) {
        found.push(`${relative(ROOT, path)}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${what}`);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe("the builders of a paid call", () => {
  it("are given the account's guard at every call, and used only as calls", () => {
    // Only a file that names a builder can hold a problem, so only those are parsed: parsing all of them (20 MB) took 5 s and more on CI.
    const naming = new RegExp(`\\b(?:${Object.keys(BUILDERS).join("|")})\\b`);
    const problems = productSources()
      .filter((path) => naming.test(readFileSync(path, "utf8")))
      .flatMap(problemsIn);
    expect(problems, "pass the account's guard (the 4th argument); only a check that a model is configured may pass undefined").toEqual([]);
  }, 30_000);

  it("are found where they are called, so the check is not empty", () => {
    const calls = productSources().flatMap((path) => {
      const text = readFileSync(path, "utf8");
      return Object.keys(BUILDERS)
        .filter((name) => new RegExp(`\\b${name}\\(`).test(text))
        .map((name) => `${relative(ROOT, path)} ${name}`);
    });
    expect(calls.some((call) => call.startsWith("apps/edge/src/sylo.ts"))).toBe(true);
  });

  it("see a builder passed round, aliased or called with an explicit undefined", () => {
    const scratch = join(ROOT, "tools", "src", "paid-calls-fixture.tmp.ts");
    const cases = [
      ["turnModel(env, log, 'turn', undefined);", "does more than check"],
      ["const m = turnModel; m(env);", "used other than as a call"],
      ["import { turnModel as m } from './turn-host.ts'; m(env);", "used other than as a call"],
      ["labelModel(env, log, 'turn');", "without the account's guard"],
      // biome-ignore lint/security/noSecrets: fixture source, not a secret
      ["musicMakerFromEnv(env, send, undefined, undefined);", "does more than check"],
      // biome-ignore lint/security/noSecrets: fixture source, not a secret
      ["safetyJudgeFromEnv(env, onCall);", "without the account's guard"],
      // biome-ignore lint/security/noSecrets: fixture source, not a secret
      ["safetyJudgeFromEnv(env, onCall, undefined);", "does more than check"],
    ] as const;
    for (const [code, message] of cases) {
      writeFileSync(scratch, code);
      try {
        expect(problemsIn(scratch).join("\n"), code).toContain(message);
      } finally {
        rmSync(scratch);
      }
    }
    writeFileSync(scratch, "turnModel(env, log, 'turn', guard); if (turnModel(env) !== undefined) {}");
    try {
      expect(problemsIn(scratch)).toEqual(["tools/src/paid-calls-fixture.tmp.ts:1 turnModel is called without the account's guard"]);
    } finally {
      rmSync(scratch);
    }
  });
});

// The hourly memory upkeep (`apps/edge/src/memory-upkeep.ts`) makes no paid call itself and touches no guard: the models of its parts are built where the
// sweep, the filing call, the merge, the page writer and the brief's composing are, each on the account's own `mepedia` guard, which alone bounds them.
describe("the hourly memory upkeep", () => {
  const Upkeep = "apps/edge/src/memory-upkeep.ts";
  const EdgeObject = "apps/edge/src/sylo.ts";

  it("names no paid API, builds no model and wraps no guard: its calls are the host's, on the account's guard", () => {
    const text = readFileSync(join(ROOT, Upkeep), "utf8");
    expect(PAID.test(text)).toBe(false);
    expect(text).not.toMatch(/PersonGuard|SpendGuard/u);
    expect(new RegExp(`\\b(?:${Object.keys(BUILDERS).join("|")})\\b`).test(text)).toBe(false);
    expect(problemsIn(join(ROOT, Upkeep))).toEqual([]);
  });

  it("is built with the account's guard: every model of a part is on the account's mepedia guard, with no cap of the upkeep's between", () => {
    const text = readFileSync(join(ROOT, EdgeObject), "utf8");
    expect(text).not.toMatch(/#upkeepGuard|#upkeep\.guard\(/u);
    const built = [
      // the catch-up (the sweep's model), the filing call, the merge and its check, the page writer, the brief's composing
      /labelModel\(this\.#modelSource\(\), this\.#log, "background", this\.#spend\.as\("mepedia"\), "reading"\)/u,
      /labelModel\(this\.#modelSource\(\), this\.#log, "background", this\.#spend\.as\("mepedia"\), true\)/u,
      /mergeModel: \(\) => labelModel\(this\.#modelSource\(\), this\.#log, "background", this\.#spend\.as\("mepedia"\)\)/u,
      /checkModel: \(\) => checkModel\(this\.#modelSource\(\), this\.#log, this\.#spend\.as\("mepedia"\)\)/u,
      /writerModel: \(\) => writerModel\(this\.#modelSource\(\), this\.#log, this\.#spend\.as\("mepedia"\)\)/u,
      /this\.#hourlyUpkeep\(\) \? this\.#spend\.as\("mepedia"\) : this\.#desk\("brief"\)/u,
    ];
    for (const each of built) {
      expect(text).toMatch(each);
    }
    // the guard is the fourth argument of each builder, which the builders' check above holds for every call
    expect(problemsIn(join(ROOT, EdgeObject))).toEqual([]);
  });

  it("sees a model built in the upkeep without a guard", () => {
    const scratch = join(ROOT, "tools", "src", "paid-calls-fixture.tmp.ts");
    writeFileSync(scratch, "labelModel(env, log, 'background');");
    try {
      expect(problemsIn(scratch).join("\n")).toContain("without the account's guard");
    } finally {
      rmSync(scratch);
    }
  });
});

describe("calls to Composio", () => {
  it("never make a trigger, a webhook or a session: the adapter has no such call", () => {
    const adapter = productSources()
      .map((path) => relative(ROOT, path))
      .filter((path) => path.startsWith("apps/edge/src/connectors/composio/"));
    expect(adapter.length).toBeGreaterThan(0);
    const named = adapter.filter((path) => /trigger|webhook|tool_router|\/sessions\b|\/mcp\b/i.test(readFileSync(join(ROOT, path), "utf8")));
    expect(named, "Composio is called only for connected accounts, auth configs, tools and the proxy").toEqual([]);
  });
});

// The account's books: every paid layer the account's object builds is handed a guard of one category, and the ledger itself is touched only to ask or to
// book under one. `AccountSpend.record` takes the category as a required argument and `as` takes a `SparksCategory`, so a missing one fails the typecheck;
// this check reads the object's source so a category that is not a fixed word, or a bare ledger handed on, fails here as well.
const ACCOUNT_OBJECT = "apps/edge/src/sylo.ts";
// `spentOn` reads a task's row; `inRun` and `scoped` run work as a task's and `originOf` names the task a guard books for: none hands out or books a guard of its own.
const LEDGER_READS = new Set([
  "allows",
  "limit",
  "sparks",
  "sparksHeld",
  "breakdown",
  "split",
  "today",
  "appSparks",
  "retellAt",
  "retellDue",
  "ledger",
  "spentOn",
  "inRun",
  "scoped",
  "originOf",
  // Storage past the plan: the balance, a credit to it (the developer route's) and a booking whose one category ("storage") is fixed by the method itself.
  "balance",
  "credit",
  "bookStorage",
]);
/**
 * What the ledger hands out: `as` a guard of one category, `booker` the guards of one piece of work (a category at a time), which take the app the work came from, and
 * `own` the person's own work's guards a category at a time. Inside a task none is used directly: its guards come from the run's own work (`taskBookings`).
 */
// `safetyGuard` is the check of another person's item: a task never reaches it, and no field keeps it.
const LEDGER_HANDS = new Set(["as", "shared", "booker", "own", "safetyGuard"]);

const isLedger = (node: ts.Node): boolean =>
  ts.isPropertyAccessExpression(node) && node.expression.kind === ts.SyntaxKind.ThisKeyword && node.name.text === "#spend";

/** The lab's table of the desks that are not a task's: `deskCategory(desk, lab)` is a fixed word of the fixed list, by the table itself (`account-spend.test.ts`). */
const isDeskTable = (node: ts.Expression): boolean => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "deskCategory";

const namesCategory = (node: ts.Expression | undefined): boolean =>
  node !== undefined &&
  ((ts.isStringLiteral(node) && (sparksCategories as readonly string[]).includes(node.text)) ||
    isDeskTable(node) ||
    (ts.isConditionalExpression(node) && namesCategory(node.whenTrue) && namesCategory(node.whenFalse)));

/** The work's guards: at most the app, which names no category, and the task they book for; each guard asks for its own (`books("images")`). */
function bookerUse(call: ts.Node): string | undefined {
  return ts.isCallExpression(call) && call.arguments.length <= 2 ? undefined : "booker() takes the app the work came from and the task it is for, or nothing";
}

/** How the ledger's methods that hand out or book are used: why a use is wrong, undefined where it is right. */
const LEDGER_USES: Readonly<Record<string, (call: ts.Node) => string | undefined>> = {
  as: (call) =>
    ts.isCallExpression(call) && (namesCategory(call.arguments[0]) || isGatewayCategory(call, call.arguments[0]))
      ? undefined
      : "as() is not given one of the fixed categories as a word",
  // The shared door (the judges' and the gateway's guards, a desk's by the lab's table) is a guard of one fixed category like `as`; a task's work reaches it under `inRun`.
  shared: (call) =>
    ts.isCallExpression(call) && (namesCategory(call.arguments[0]) || isGatewayCategory(call, call.arguments[0]))
      ? undefined
      : "shared() is not given one of the fixed categories as a word",
  booker: bookerUse,
  // A deep import's guard: its category is fixed in the guard ("imports") and it books onto the import's own ledger, so it takes the import's access and nothing else.
  importGuard: (call) => (ts.isCallExpression(call) && call.arguments.length === 1 ? undefined : "importGuard() takes the import's access and nothing else"),
  own: (call) => (ts.isCallExpression(call) && call.arguments.length === 0 ? undefined : "own() takes nothing: it is the person's own work's guards"),
  // The check of another person's item: its row ("safety", the day's and never the week's) and its cap are fixed in the guard, so it takes nothing.
  safetyGuard: (call) =>
    ts.isCallExpression(call) && call.arguments.length === 0 ? undefined : "safetyGuard() takes nothing: its row and its cap are fixed in the guard",
  record: (call) =>
    ts.isCallExpression(call) && call.arguments.length === 3 && namesCategory(call.arguments[2])
      ? undefined
      : "record() is not given one of the fixed categories as its third argument",
  // A home's runtime is told the account's ledger by its relay (the home spec, rule 28): it books nothing, so it names no category.
  take: (call) => (ts.isCallExpression(call) && call.arguments.length === 1 ? undefined : "take() is given the relay's ledger and nothing else"),
};

/** Why the ledger, as `node` uses it, is not used with a category; undefined where it is. */
function ledgerUse(node: ts.Node): string | undefined {
  const parent = node.parent;
  if (ts.isBinaryExpression(parent) && parent.left === node && parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
    return undefined;
  }
  if (!ts.isPropertyAccessExpression(parent) || parent.expression !== node) {
    return "the account's ledger is handed on bare; hand on a guard of one category, this.#spend.as(...)";
  }
  const use = parent.name.text;
  const check = Object.hasOwn(LEDGER_USES, use) ? LEDGER_USES[use] : undefined;
  if (check !== undefined) {
    return check(parent.parent);
  }
  return LEDGER_READS.has(use) ? undefined : `the account's ledger is used as .${use}, which this check does not know`;
}

/**
 * The one place a category is not a word: the relay's gateway books a home's paid call under the category the home's request names (the home
 * spec, rule 25), which the tunnel's frame check takes only from the fixed list. Allowed as `category` in the relay's setup alone.
 */
function isGatewayCategory(call: ts.Node, argument: ts.Expression | undefined): boolean {
  if (argument === undefined || !ts.isIdentifier(argument) || argument.text !== "category") {
    return false;
  }
  for (let at: ts.Node | undefined = call; at !== undefined; at = at.parent) {
    if (ts.isMethodDeclaration(at)) {
      return at.name.getText() === "#newRelay";
    }
  }
  return false;
}

function ledgerProblems(path: string, text: string): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    const problem = isLedger(node) ? ledgerUse(node) : undefined;
    if (problem !== undefined) {
      found.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${problem}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

// Which category each paid path books under, not only that it names one. A path is found by the method that holds it (`constructor` for the object's
// own setup) and the property it is handed to, and the category is the word(s) it books under (`browser|tasks`: a condition between two).
const paths: Readonly<Record<string, string | readonly string[]>> = {
  "#bookBox@own": "browser", // the browser box's seconds, shared among the tasks that hold it; this is what books them when nobody does
  "constructor@judge": "browser", // the press judge
  "constructor@questionJudge": "browser",
  "constructor@transcriber": "chat", // voice messages in the conversation
  "#newCalls@record": "calls", // call minutes and lookups
  "#newCalls@model": "calls",
  "#newCallVoice@transcriber": "calls",
  "#newFeed@model": "feed",
  "#newFeed@search": "feed",
  "#newFeed@embed": "feed",
  "#newFeed@judge": "feed",
  "#newFeed@bookNews": "feed",
  "#newFeed@bookPicture": "feed",
  "#uncensoredTurn@": "uncensored", // the Uncensored model's own calls: a search or picture made from an Uncensored chat books under its usual category
  "#purgeComposio@": "connectors",
  "#composio@": ["connectors", "chat"], // a connection's calls, and the check of what a tool costs, through the person's own guards or the run's
  "#newImports@model": "imports",
  "#hostFor@model": "chat",
  "#turnRun@search": "chat",
  "#newRuns@model": "browser|tasks",
  "#taskRun@search": "tasks",
  "#newRoutineRuns@model": "desk:routine", // a routine's turn: by the lab's table (chat), in the default mode a task's (tasks)
  "#newRoutineRuns@search": "desk:routine",
  "#secondStep@search": "chat",
};

/** The string literals under a node, joined: the category word(s) a booking names. */
function wordsIn(node: ts.Node | undefined): string {
  const out: string[] = [];
  const walk = (at: ts.Node): void => {
    if (ts.isStringLiteral(at)) {
      out.push(at.text);
    }
    ts.forEachChild(at, walk);
  };
  if (node !== undefined) {
    walk(node);
  }
  return out.join("|");
}

/** Where a node stands: the method (or the constructor) that holds it and the property it is handed to. */
function placeOf(node: ts.Node, method: string, property: string): [string, string] {
  if (ts.isConstructorDeclaration(node)) {
    return ["constructor", property];
  }
  if ((ts.isMethodDeclaration(node) || ts.isGetAccessor(node)) && node.name !== undefined) {
    return [node.name.getText(), ""];
  }
  if (ts.isPropertyAssignment(node) && ts.isIdentifier(node.name)) {
    return [method, node.name.text];
  }
  return [method, property];
}

/**
 * The category word(s) a node books under when it is a call to the ledger's `as` or `record`, or to a run's own guards: `this.#runSpend(runId, "images")`, or a work's
 * `books("images")`, which is how a task and the layers it reaches are handed their guards (`run-work.ts`).
 */
function bookedWords(node: ts.Node): string | undefined {
  if (!ts.isCallExpression(node)) {
    return undefined;
  }
  const callee = node.expression;
  if (ts.isPropertyAccessExpression(callee) && callee.expression.kind === ts.SyntaxKind.ThisKeyword && callee.name.text === "#runSpend") {
    return wordsIn(node.arguments[1]);
  }
  // A desk that is not a task's books by the lab's table (`deskCategory`, tested in `account-spend.test.ts`): the path is filed under the desk's name.
  if (ts.isPropertyAccessExpression(callee) && callee.expression.kind === ts.SyntaxKind.ThisKeyword && callee.name.text === "#desk") {
    return `desk:${wordsIn(node.arguments[0])}`;
  }
  if ((ts.isPropertyAccessExpression(callee) && callee.name.text === "books") || (ts.isIdentifier(callee) && callee.text === "books")) {
    return wordsIn(node.arguments[0]);
  }
  if (!ts.isPropertyAccessExpression(callee) || !isLedger(callee.expression)) {
    return undefined;
  }
  const use = callee.name.text;
  return use === "as" || use === "shared" || use === "record" ? wordsIn(node.arguments[use === "record" ? 2 : 0]) : undefined;
}

/** Every booking in the account's object, by where it stands, with the category word(s) it books under. */
function bookings(path: string, text: string): Map<string, string[]> {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const found = new Map<string, string[]>();
  const visit = (node: ts.Node, method: string, property: string): void => {
    const [at, prop] = placeOf(node, method, property);
    const words = bookedWords(node);
    if (words !== undefined) {
      const key = `${at}@${prop}`;
      found.set(key, [...(found.get(key) ?? []), words]);
    }
    ts.forEachChild(node, (child) => visit(child, at, prop));
  };
  visit(file, "", "");
  return found;
}

/**
 * What a Hub app's task pays for is the app's own work, so nothing a task reaches books through the account's ledger by itself. The foundation is the types, not this
 * check: the ledger's `as` hands out a `PersonGuard` and its `booker` the guards of one work (`RunGuard`s), and every paid layer a task reaches takes the run's
 * (`Booker`, `RunGuard`: the connected apps' client, the cloud box's holders, a computer call's hold), so handing it the person's own does not typecheck. What the
 * types cannot hold is the layers a person's and a run's work share (the desks of pictures and clips take a `Booker` or the person's `PersonBooker`; the model and the
 * search take any `SpendGuard`), and a method that mints a guard. This walk reads those: from the task method through every method it names and every field it reads (the expression a field is made from, in the constructor
 * or where it is declared), and flags a use of the ledger that hands out a guard or books, in any of them, unless the unit is one of the layers listed below. A
 * guard held in a field, an alias, and the ledger passed whole (the ledger is not a guard, so a layer refuses it, and `ledgerProblems` refuses any bare use) are all
 * covered by naming no way of reaching the ledger but `this.#spend.method(...)`, which the walk then sees wherever it stands.
 */
const TASK_METHOD = "#newRuns";

/** A layer the task walk does not enter, why, and where it may be named from (any method when absent): a layer listed here is the person's own books or the one place guards are made. */
interface PersonLayer {
  readonly why: string;
  /** The methods (or fields) that may name it; one that names it from anywhere else is a task reaching a person's layer by a way this list did not allow. */
  readonly from?: readonly string[];
  /** False for a layer a task must not reach at all: it hands out the person's own guards, so a task that reaches it by any route is refused. */
  readonly forTasks?: false;
}

/**
 * The layers a task reaches that book the person's own way, or make guards, and why. A layer a task reaches that is not here must take its guard from the run's work; what
 * a Hub app's figure leaves out because of the first kind is listed in `docs/architecture/sparks-usage.md` ("Not yet the app's"). The ones with a `from` are doors: they
 * hand out the person's own guards, and may be named only from where the list says, so a task's own path cannot be given one.
 */
const PERSON_ONLY: Readonly<Record<string, PersonLayer>> = {
  "#appBooks": {
    why: "the one place a run's guards are made, from the Hub app a work names; a task takes them from its run's work, and the box's holders from the app noted with them",
    from: ["#runWork", "#bookBox"],
  },
  "#personBooks": {
    why: "the person's own work's guards, for the pictures and clips of a turn and of a routine's run: a task is handed its run's, never these",
    from: ["#turnRun", "#newRoutineRuns"],
    forTasks: false,
  },
  "#turnChatSpend": { why: "the search of a turn's approved second step, which is the person's own work", from: ["#secondStep"] },
  "#taskNamerSpend": {
    why: "the name of a task the person's own turn or routine starts, made before the task exists, so no run's work to book as; a Hub app's start is never named",
    from: ["#taskNamer"],
  },
  "#modelProbeSpend": { why: "the host's check that a task model is configured: it sends no call, so no run's work is booked", from: ["#newRuns"] },
  "#newTurns": { why: "the conversation's turns, built when the object is sealed: a turn is the person's, whatever a task it started goes on to do" },
};

/**
 * The layers a task's context holds that book the person's own way, held in a field of the object (the walk follows methods, and a field made of a guard is refused: `heldGuards`),
 * each with why it has no run to book as, and the method a task reaches it through. The list is the explicit one: a layer that is a field and books the person's own, and is not
 * here, is either handed the run's `Booker` where a task reaches it (the connected apps' client and the check of a tool's cost are), or not a task's. Also in
 * `docs/architecture/sparks-usage.md` ("Not yet the app's").
 */
const TASK_PERSON_LAYERS: Readonly<Record<string, { readonly why: string; readonly through: string }>> = {
  "#calls": {
    why: "the phone line: call minutes and lookups are booked as the line reports them, by call and outside any run's slice, so there is no run to book as, and each dial needs the person's approval card",
    through: "#phonePart",
  },
  "#memoryIndex": {
    why: "the memory desk: its embedder embeds a query and a note as the person's own Mepedia work, one desk for the account and not one for each run",
    through: "#memorySearchFor",
  },
};

/** Whether `node` is a guard made by the ledger: `this.#spend.as(...)`, `this.#spend.booker(...)`, and what is made of them, called or handed a category (`booker(app)(category)`). */
function isMint(node: ts.Node): boolean {
  if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node)) {
    return isMint(node.expression);
  }
  if (!ts.isCallExpression(node)) {
    return false;
  }
  const callee = node.expression;
  if (ts.isPropertyAccessExpression(callee) && isLedger(callee.expression)) {
    return LEDGER_HANDS.has(callee.name.text);
  }
  return isMint(callee);
}

/** The unit's name is the methods' alone: a field is not walked, and one that is a guard is refused where it is made (`heldGuards`). */
/** The methods of the object, by name (the units that are not fields). */
function methodsOf(file: ts.SourceFile): Map<string, ts.MethodDeclaration | ts.GetAccessorDeclaration> {
  const found = new Map<string, ts.MethodDeclaration | ts.GetAccessorDeclaration>();
  const visit = (node: ts.Node): void => {
    if ((ts.isMethodDeclaration(node) || ts.isGetAccessor(node)) && node.name !== undefined) {
      found.set(node.name.getText(), node);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** The methods of the object that `node` names as `this.#name`, called, read or handed on. */
function namedUnits(node: ts.Node, units: ReadonlyMap<string, unknown>): Set<string> {
  const named = new Set<string>();
  const visit = (at: ts.Node): void => {
    if (ts.isPropertyAccessExpression(at) && at.expression.kind === ts.SyntaxKind.ThisKeyword && units.has(at.name.text)) {
      named.add(at.name.text);
    }
    ts.forEachChild(at, visit);
  };
  visit(node);
  return named;
}

/** The methods a task reaches from its own, each with the method it was first reached from; the layers of `person` are reached but not entered. */
function reachedFrom(root: string, methods: ReadonlyMap<string, ts.Node>, person: ReadonlySet<string>): Map<string, string | undefined> {
  const reached = new Map<string, string | undefined>();
  const queue: [string, string | undefined][] = [[root, undefined]];
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const [name, from] = next;
    const method = methods.get(name);
    if (reached.has(name) || method === undefined) {
      continue;
    }
    reached.set(name, from);
    if (person.has(name)) {
      continue;
    }
    for (const callee of namedUnits(method, methods)) {
      queue.push([callee, name]);
    }
  }
  return reached;
}

/** How a unit was reached: `#a to #b to #c`. */
function routeTo(name: string, reached: ReadonlyMap<string, string | undefined>): string {
  const route: string[] = [name];
  for (let from = reached.get(name); from !== undefined; from = reached.get(from)) {
    route.unshift(from);
  }
  return route.join(" to ");
}

/** Whether a read place, in a task, names the run's work: a turn's read, which is the person's, does not. */
function namesRun(place: ts.Node | undefined): boolean {
  if (place === undefined || !ts.isObjectLiteralExpression(place)) {
    return false;
  }
  const given = (name: string): ts.PropertyAssignment | undefined =>
    place.properties.find((each): each is ts.PropertyAssignment => ts.isPropertyAssignment(each) && each.name.getText() === name);
  const turn = given("origin")?.initializer.getText() === '"turn"';
  return turn || given("work") !== undefined;
}

/** The calls of the object's own methods: `this.#method(...)` is `["#method", call]`, and `this.#field.method(...)` is `["#field.method", call]`. */
function calleeOf(node: ts.Node): string | undefined {
  return ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) ? node.expression.getText().replace(/^this\./, "") : undefined;
}

/** What is wrong with `node`, as the work of a task that reaches it: a booking of the person's own, or a read in the box that names no run. */
function taskProblem(node: ts.Node): string | undefined {
  if (isLedger(node) && ts.isPropertyAccessExpression(node.parent) && node.parent.expression === node) {
    const use = node.parent.name.text;
    return LEDGER_HANDS.has(use) || use === "record" ? `${use}() %where is not through the run's own guards` : undefined;
  }
  // The pages a task reads in the cloud box keep it up, and are booked as the work of the run that read them: its read place names the run's work.
  return calleeOf(node) === "#boxReads.reads" && !namesRun(ts.isCallExpression(node) ? node.arguments[0] : undefined)
    ? "#boxReads.reads() %where is not given the run's work, whose work the box's seconds are"
    : undefined;
}

/** Each use of the ledger that hands out a guard or books, in the task method and every method it reaches but a person-only layer. */
function taskBookings(path: string, text: string, layers: Readonly<Record<string, PersonLayer>> = PERSON_ONLY): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const methods = methodsOf(file);
  const person = new Set(Object.keys(layers));
  const reached = reachedFrom(TASK_METHOD, methods, person);
  const found: string[] = [];
  for (const name of reached.keys()) {
    if (layers[name]?.forTasks === false) {
      found.push(`${path} ${routeTo(name, reached)}: a task reaches ${name}, which hands out the person's own guards`);
    }
    const method = methods.get(name);
    if (method === undefined || person.has(name)) {
      continue;
    }
    const where = name === TASK_METHOD ? "inside a task" : `in ${routeTo(name, reached)}, which a task reaches`;
    const inside = (node: ts.Node): void => {
      const problem = taskProblem(node);
      if (problem !== undefined) {
        found.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${problem.replace("%where", where)}`);
      }
      ts.forEachChild(node, inside);
    };
    inside(method);
  }
  return found;
}

/** Each method or field that names a door from a place its list does not allow: a task, or anything else, reaching the person's own guards by a way nobody listed. */
function doorProblems(path: string, text: string, layers: Readonly<Record<string, PersonLayer>> = PERSON_ONLY): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const methods = methodsOf(file);
  const found: string[] = [];
  const check = (name: string, nodes: readonly ts.Node[], what: string): void => {
    for (const node of nodes) {
      for (const named of namedUnits(node, methods)) {
        const allowed = layers[named]?.from;
        if (allowed !== undefined && !allowed.includes(name) && name !== named) {
          // A field made of a door is a way round the list: whoever reads the field has the guard without naming the door.
          found.push(
            `${path}: ${what} ${name} ${what === "the field" ? "is made of" : "names"} ${named}, which only ${allowed.join(", ")} may (${layers[named]?.why})`,
          );
        }
      }
    }
  };
  for (const [name, method] of methods) {
    check(name, [method], "the method");
  }
  for (const [name, nodes] of fieldsOf(file)) {
    check(name, nodes, "the field");
  }
  return found;
}

/** The expressions each field of the object is made from: where it is declared, and each `this.#field = ...`. */
function fieldsOf(file: ts.SourceFile): Map<string, ts.Node[]> {
  const fields = new Map<string, ts.Node[]>();
  const add = (name: string, node: ts.Node): void => void fields.set(name, [...(fields.get(name) ?? []), node]);
  const visit = (node: ts.Node): void => {
    if (ts.isPropertyDeclaration(node) && node.initializer !== undefined && ts.isPrivateIdentifier(node.name)) {
      add(node.name.getText(), node.initializer);
    } else if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
      ts.isPrivateIdentifier(node.left.name)
    ) {
      add(node.left.name.getText(), node.right);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return fields;
}

/**
 * The fields that are a guard: made, where they are declared or assigned, of the ledger's `as` or `booker`, or of a method that returns one (`this.#books = this.#personBooks()`).
 * A guard held in a field reaches a layer without any method that hands it on naming the ledger, so no task's walk sees it, which is how the person's own `booker()` once reached
 * a task's connected apps from the constructor. A guard is a value a method hands on, never a field; a layer that holds one (a desk, a client) is made of it where it is made.
 */
function heldGuards(path: string, text: string): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const methods = methodsOf(file);
  const returnsGuard = (name: string): boolean => {
    const method = methods.get(name);
    let found = false;
    const visit = (node: ts.Node): void => {
      found ||= ts.isReturnStatement(node) && node.expression !== undefined && isMint(node.expression);
      if (!ts.isFunctionLike(node) || node === method) {
        ts.forEachChild(node, visit);
      }
    };
    if (method !== undefined) {
      visit(method);
    }
    return found;
  };
  const found: string[] = [];
  for (const [name, nodes] of fieldsOf(file)) {
    for (const node of nodes) {
      const via =
        ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword
          ? node.expression.name.text
          : undefined;
      if (isMint(node) || (via !== undefined && returnsGuard(via))) {
        found.push(
          `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} the field ${name} holds a guard: hand a guard on as a value, never keep one in a field`,
        );
      }
    }
  }
  return found;
}

/**
 * The cloud box's seconds are booked by the box's own life, built when the object is, with nothing a task passes through: so what keeps them the run's is that the one
 * method it calls books only through `bookBox` (`run-work.ts`), which shares them among the tasks that hold the box and those that read in it, each through its own
 * guard. The person's own guard may be handed to `bookBox` as what books them when nobody does, and nowhere else.
 */
const BOX_METHOD = "#bookBox";

/** Why the box's booking method does not book the box's seconds as the runs', or nothing when it does. */
function boxBookings(path: string, text: string): string[] {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const method = methodsOf(file).get(BOX_METHOD);
  if (method === undefined) {
    return [`${path} has no ${BOX_METHOD}, which books the box's seconds`];
  }
  const found: string[] = [];
  let through = false;
  const visit = (node: ts.Node, inBook: boolean): void => {
    const books = ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "bookBox";
    through ||= books;
    if (isLedger(node) && !inBook) {
      found.push(
        `${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${BOX_METHOD} uses the ledger other than as what bookBox() books under when no run does`,
      );
    }
    ts.forEachChild(node, (child) => visit(child, inBook || books));
  };
  visit(method, false);
  return through ? found : [...found, `${path} ${BOX_METHOD} does not book through bookBox(), which shares the box's seconds among the runs it is up for`];
}

/** The desks that make a paid thing for a work, and the one category each books under, always through the work's own `books`. */
const DESKS: Readonly<Record<string, string>> = {
  "apps/edge/src/image-desk.ts": "images",
  "apps/edge/src/video-desk.ts": "video",
  "apps/edge/src/music/desk.ts": "music",
};

/** The category words a file's `books(...)` calls name, and any booking it makes through a ledger of its own. */
function deskBookings(path: string, text: string): { readonly words: string[]; readonly own: string[] } {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const words: string[] = [];
  const own: string[] = [];
  const visit = (node: ts.Node): void => {
    const said = bookedWords(node);
    if (said !== undefined) {
      words.push(said);
    }
    if (
      ts.isPropertyAccessExpression(node) &&
      (node.name.text === "bookClip" || (node.name.text === "record" && node.expression.getText().endsWith("ledger")))
    ) {
      own.push(`${path}:${file.getLineAndCharacterOfPosition(node.getStart()).line + 1} ${node.getText()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { words, own };
}

describe("the account's books inside a task", () => {
  it("are made through the run's own guards: no bare booking inside the task tool, which could leave the Hub app out", () => {
    expect(taskBookings(ACCOUNT_OBJECT, readFileSync(join(ROOT, ACCOUNT_OBJECT), "utf8"))).toEqual([]);
  });

  it("see a booking inside the task's method that names no app, and one outside it that is allowed", () => {
    const inside = (body: string): string => `class A { ${TASK_METHOD}() { return { tool: () => ({ search: ${body} }) }; } }`;
    for (const body of [
      "searchFromEnv(e, u, s, this.#spend.as('tasks'))",
      "this.#spend.record(1, 0, 'tasks')",
      // biome-ignore lint/security/noSecrets: fixture source, not a secret
      "this.#spend.booker(undefined)('tasks')",
      // biome-ignore lint/security/noSecrets: fixture source, not a secret
      "safetyJudgeFromEnv(e, u, this.#spend.safetyGuard())",
    ]) {
      expect(taskBookings("fixture.ts", inside(body)).join("\n"), body).toContain("not through the run's own guards");
    }
    // The run's own guards, and a read of the ledger, are what a task may use.
    expect(taskBookings("fixture.ts", inside("searchFromEnv(e, u, s, kept.books('tasks'))"))).toEqual([]);
    expect(taskBookings("fixture.ts", inside("this.#spend.limit()"))).toEqual([]);
    expect(taskBookings("fixture.ts", "class A { #elsewhere() { return this.#spend.as('tasks'); } }")).toEqual([]);
  });

  it("see a helper method the task reaches, however far down, hand the person's own guard to a paid layer", () => {
    // The shape that once passed: a method outside the task's own hands the person's `booker()` to the pictures, and again to the connected apps.
    const pays = (guard: string): string => `pic(kept, ${guard})`;
    const helper = (body: string): string => `class A { ${TASK_METHOD}() { return this.#picturesOf(kept); } #picturesOf(kept) { return ${body}; } }`;
    // biome-ignore lint/security/noSecrets: fixture source, not a secret
    for (const body of [pays("this.#spend.booker(undefined)('tasks')"), "this.#spend.as('tasks')", "this.#spend.record(1, 0, 'tasks')"]) {
      const found = taskBookings("fixture.ts", helper(body)).join("\n");
      expect(found, body).toContain("which a task reaches is not through the run's own guards");
      expect(found, body).toContain("#newRuns to #picturesOf");
    }
    // A door a task must not reach is refused wherever it is reached from, and what it hands out is not looked into.
    const door = `class A { ${TASK_METHOD}() { return this.#a(); } #a() { return this.#personBooks(); } #personBooks() { return this.#spend.booker(undefined); } }`;
    const doors = { "#personBooks": { why: "the person's own", forTasks: false } } as const;
    expect(taskBookings("fixture.ts", door, doors).join("\n")).toContain(
      "#newRuns to #a to #personBooks: a task reaches #personBooks, which hands out the person's own guards",
    );
    expect(taskBookings("fixture.ts", `class A { ${TASK_METHOD}() { return 1; } #personBooks() { return this.#spend.booker(undefined); } }`, doors)).toEqual(
      [],
    );
    const twice = `class A { ${TASK_METHOD}() { return this.#a(); } #a() { return this.#b(); } #b() { return this.#spend.as('chat'); } }`;
    expect(taskBookings("fixture.ts", twice).join("\n")).toContain("#newRuns to #a to #b");
    // A helper that books through the run's own guards, or only reads the ledger, is fine; so is one the task never reaches.
    expect(taskBookings("fixture.ts", helper(pays("kept.books('tasks')")))).toEqual([]);
    expect(taskBookings("fixture.ts", helper("this.#spend.limit()"))).toEqual([]);
    expect(taskBookings("fixture.ts", `class A { ${TASK_METHOD}() { return 1; } #elsewhere() { return this.#spend.as('images'); } }`)).toEqual([]);
    // The listed person-only layers are not entered: nothing under them is the task's.
    const listed = `class A { ${TASK_METHOD}() { return this.#judge(); } #judge() { return this.#deeper(); } #deeper() { return this.#spend.as('chat'); } }`;
    expect(taskBookings("fixture.ts", listed).join("\n")).toContain("#newRuns to #judge to #deeper");
    expect(taskBookings("fixture.ts", listed, { "#judge": { why: "a fixture" } })).toEqual([]);
  });

  it("see a door to the person's own guards named from where its list does not allow", () => {
    const doors = { "#personBooks": { why: "the person's own work's", from: ["#newTurns"] } } as const;
    const named = (from: string): string => `class A { ${from}() { return this.#personBooks(); } #personBooks() { return this.#spend.booker(undefined); } }`;
    expect(doorProblems("fixture.ts", named("#newTurns"), doors)).toEqual([]);
    // A task's own path, a helper of it and a field it reads are all places the list did not allow.
    for (const from of [TASK_METHOD, "#helper"]) {
      expect(doorProblems("fixture.ts", named(from), doors).join("\n"), from).toContain(`the method ${from} names #personBooks, which only #newTurns may`);
    }
    // A field made of a door is a way round the list: whoever reads the field has the guard without naming the door.
    expect(doorProblems("fixture.ts", `class A { #books = this.#personBooks(); #personBooks() { return 1; } }`, doors).join("\n")).toContain(
      "the field #books is made of #personBooks",
    );
  });

  it("see a task's read in the cloud box that does not name the run's work, which would leave its seconds to the person", () => {
    const reading = (place: string): string => `class A { ${TASK_METHOD}() { return { browserReads: this.#boxReads.reads(${place}) }; } }`;
    expect(taskBookings("fixture.ts", reading('{ origin: "task", sliceEndsAt: () => 1 }')).join("\n")).toContain("is not given the run's work");
    expect(taskBookings("fixture.ts", reading("place")).join("\n")).toContain("is not given the run's work");
    expect(taskBookings("fixture.ts", reading('{ origin: "task", work: kept, sliceEndsAt: () => 1 }'))).toEqual([]);
  });

  it("find the task method, every person-only layer still reached and every door's callers, so the check is not empty and its list never goes stale", () => {
    const text = readFileSync(join(ROOT, ACCOUNT_OBJECT), "utf8");
    expect(text).toContain(`${TASK_METHOD}(`);
    expect(bookings(ACCOUNT_OBJECT, text).get("#taskRun@search")).toEqual(["tasks"]);
    const file = ts.createSourceFile(ACCOUNT_OBJECT, text, ts.ScriptTarget.Latest, true);
    const methods = methodsOf(file);
    // Each listed layer is a method of the object, and the task does reach it: one nothing reaches is a line to delete.
    const reached = reachedFrom(TASK_METHOD, methods, new Set(Object.keys(PERSON_ONLY)));
    for (const [name, layer] of Object.entries(PERSON_ONLY)) {
      expect(methods.has(name), `${name} is no longer a method of ${ACCOUNT_OBJECT}`).toBe(true);
      if (layer.forTasks !== false) {
        expect(reached.has(name), `${name} is not reached by a task any more; take it out of PERSON_ONLY`).toBe(true);
      }
    }
    // Each caller a door lists still names it, and nothing else does (`doorProblems`).
    for (const [name, layer] of Object.entries(PERSON_ONLY)) {
      for (const from of layer.from ?? []) {
        const method = methods.get(from);
        expect(method !== undefined && namedUnits(method, methods).has(name), `${from} no longer names ${name}; take it out of its list`).toBe(true);
      }
    }
    // Each person's layer a task's context holds in a field is still a field, and the method a task reaches it by still names it.
    const fields = fieldsOf(file);
    for (const [name, layer] of Object.entries(TASK_PERSON_LAYERS)) {
      expect(fields.has(name), `${name} is no longer a field of ${ACCOUNT_OBJECT}`).toBe(true);
      expect(reached.has(layer.through), `${layer.through} is not reached by a task any more; take ${name} out of TASK_PERSON_LAYERS`).toBe(true);
      expect(methods.get(layer.through)?.getText(), `${layer.through} does not name ${name}`).toContain(`this.${name}`);
    }
    expect(doorProblems(ACCOUNT_OBJECT, text)).toEqual([]);
    expect(reached.size).toBeGreaterThan(50);
  });

  it("hold no guard in a field of the object, however it is made", () => {
    expect(heldGuards(ACCOUNT_OBJECT, readFileSync(join(ROOT, ACCOUNT_OBJECT), "utf8"))).toEqual([]);
  });

  it("see a guard held in a field, made where it is declared, in the constructor, or by a method that returns one", () => {
    const class_ = (body: string): string => `class A { ${body} }`;
    for (const body of [
      "#books = this.#spend.booker(undefined);",
      "constructor() { this.#books = this.#spend.booker(undefined); }",
      "constructor() { this.#guard = this.#spend.as('chat'); }",
      "constructor() { this.#guard = this.#spend.booker(app)('chat'); }",
      "constructor() { this.#books = this.#personBooks(); } #personBooks() { return this.#spend.booker(undefined); }",
    ]) {
      expect(heldGuards("fixture.ts", class_(body)).join("\n"), body).toContain("holds a guard");
    }
    // A layer made of a guard where it is made is not a guard held: its desk, its client, a method that only hands one on.
    for (const body of [
      "constructor() { this.#desk = new Desk({ spend: this.#spend.as('chat') }); }",
      "constructor() { this.#calls = this.#newCalls(); } #newCalls() { return { record: (usd) => this.#spend.record(usd, 1, 'calls') }; }",
      "#hand() { return this.#spend.as('chat'); }",
    ]) {
      expect(heldGuards("fixture.ts", class_(body)), body).toEqual([]);
    }
  });

  it("book the cloud box's seconds as the runs', through bookBox and no ledger of its own", () => {
    expect(boxBookings(ACCOUNT_OBJECT, readFileSync(join(ROOT, ACCOUNT_OBJECT), "utf8"))).toEqual([]);
    const method = (body: string): string => `class A { ${BOX_METHOD}(usd) { ${body} } }`;
    const through =
      "bookBox(usd, holders, { app: (app) => this.#appBooks(app)('browser'), task: (id) => this.#appBooks(undefined, id)('browser'), own: this.#spend.shared('browser') });";
    expect(boxBookings("fixture.ts", method(through))).toEqual([]);
    // The mutation that once passed every test: the box books the person's guard itself.
    expect(boxBookings("fixture.ts", method("this.#spend.as('browser').record(usd);")).join("\n")).toContain("does not book through bookBox()");
    expect(boxBookings("fixture.ts", method(`${through} this.#spend.as('browser').record(usd);`)).join("\n")).toContain("uses the ledger other than");
    expect(boxBookings("fixture.ts", "class A {}").join("\n")).toContain("has no #bookBox");
  });

  it("are the desks' too: a picture and a clip book through the work's own guards, in their one category, and through no ledger of the desk's own", () => {
    for (const [path, category] of Object.entries(DESKS)) {
      const { words, own } = deskBookings(path, readFileSync(join(ROOT, path), "utf8"));
      expect(words.length, `${path} books nowhere`).toBeGreaterThan(0);
      expect(new Set(words), path).toEqual(new Set([category]));
      expect(own, `${path} books through a ledger of its own, which cannot know the app`).toEqual([]);
    }
  });
});

describe("the account's books", () => {
  it("name a category at every booking and every guard the account's object hands to a paid layer", () => {
    expect(ledgerProblems(ACCOUNT_OBJECT, readFileSync(join(ROOT, ACCOUNT_OBJECT), "utf8"))).toEqual([]);
  });

  it("see a bare ledger, an unnamed booking and a word that is no category", () => {
    const cases = [
      ["const x = { guard: this.#spend };", "handed on bare"],
      ["labelModel(a, b, 'background', this.#spend);", "handed on bare"],
      ["this.#spend.record(1, 0);", "third argument"],
      ["this.#spend.record(1, 0, category);", "third argument"],
      ["this.#spend.record(1, 0, 'misc');", "third argument"],
      ["this.#spend.as('misc');", "fixed categories"],
      ["this.#spend.as(category);", "fixed categories"],
      ["this.#spend.reset();", "does not know"],
      // biome-ignore lint/security/noSecrets: fixture source, not a secret
      ["this.#spend.safetyGuard('chat');", "takes nothing"],
    ] as const;
    for (const [code, message] of cases) {
      expect(ledgerProblems("fixture.ts", code).join("\n"), code).toContain(message);
    }
    expect(ledgerProblems("fixture.ts", "this.#spend.as('chat'); this.#spend.record(1, 0, 'feed'); this.#spend.limit();")).toEqual([]);
    // The filter's guard books to the day's `safety` row, which it fixes itself.
    // biome-ignore lint/security/noSecrets: fixture source, not a secret
    expect(ledgerProblems("fixture.ts", "safetyJudgeFromEnv(env, onCall, this.#spend.safetyGuard());")).toEqual([]);
    // A Hub app's work is booked under a fixed category too, and the app it came from is a second argument that names no category.
    expect(ledgerProblems("fixture.ts", "this.#spend.as('other', app); this.#spend.appSparks(app);")).toEqual([]);
    expect(ledgerProblems("fixture.ts", "this.#spend.as(app, 'other');").join("\n")).toContain("fixed categories");
    // The relay's gateway books under the home's own category word, and only there.
    expect(ledgerProblems("fixture.ts", "class A { #newRelay() { return { as: (category) => this.#spend.as(category) }; } }")).toEqual([]);
    expect(ledgerProblems("fixture.ts", "class A { #other() { return { as: (category) => this.#spend.as(category) }; } }").join("\n")).toContain(
      "fixed categories",
    );
  });

  it("find the account's ledger where it is used, so the check is not empty", () => {
    const text = readFileSync(join(ROOT, ACCOUNT_OBJECT), "utf8");
    expect((text.match(/this\.#spend\.as\("/g) ?? []).length).toBeGreaterThan(20);
  });

  it("book each paid path under the right category, not any category", () => {
    const found = bookings(ACCOUNT_OBJECT, readFileSync(join(ROOT, ACCOUNT_OBJECT), "utf8"));
    for (const [where, category] of Object.entries(paths)) {
      const expected = typeof category === "string" ? [category] : category;
      expect(found.get(where), `${where} is not found in ${ACCOUNT_OBJECT}; update the table if it moved`).toBeDefined();
      expect(found.get(where), where).toEqual(expect.arrayContaining([...expected]));
      expect(new Set(found.get(where)), `${where} books under a category the table does not name`).toEqual(new Set(expected));
    }
  });

  it("see a path filed under the wrong category", () => {
    const code = "class A { #newCalls() { return { record: (usd, calls) => this.#spend.record(usd, calls ?? 1, 'chat') }; } }";
    expect(bookings("fixture.ts", code).get("#newCalls@record")).toEqual(["chat"]);
  });
});

describe("the slot filing call is a metered-layer caller", () => {
  const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

  it("takes its model from the background model layer on the account's guard, booked as mepedia, and names no paid API itself", () => {
    const edge = read("apps/edge/src/sylo.ts");
    const host = edge.slice(edge.indexOf("filing: () => ({\n        model: labelModel("), edge.indexOf("ownChange: (id, work)"));
    expect(host).toMatch(/labelModel\(this\.#modelSource\(\), this\.#log, "background", this\.#spend\.as\("mepedia"\), true\)/u);
    expect(read("packages/loop/src/filing.ts")).not.toMatch(/fetch\(|openrouter|labelModel|turnModel/iu);
  });

  it("keeps no day count of its own: the account's guard its model is built on is the one limit", () => {
    expect(read("apps/edge/src/notes.ts")).not.toMatch(/DayCap|callsPerDay/u);
    expect(read("packages/loop/src/filing.ts")).not.toMatch(/take\(\)|callsPerDay/u);
  });
});

/** The model builders whose fourth or later argument is the guard a call is booked on. */
const MEMORY_BUILDERS = new Set(["labelModel", "checkModel", "writerModel"]);
/** The account's guards a memory desk's model may be built on: the `mepedia` guard, or a desk's own entry of the one table (`deskCategory`). */
const ACCOUNT_GUARD = /this\.#spend\.as\("mepedia"\)|this\.#desk\(/u;

/** The builder calls in `node`: each model it makes. */
function buildsIn(node: ts.Node): ts.CallExpression[] {
  const builds: ts.CallExpression[] = [];
  const find = (inner: ts.Node): void => {
    if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression) && MEMORY_BUILDERS.has(inner.expression.text)) {
      builds.push(inner);
    }
    ts.forEachChild(inner, find);
  };
  find(node);
  return builds;
}

/** What is wrong with the models a desk's host hands it (`host`, the first argument of `new Desk(...)`): a model member that builds none, or a builder with no guard. */
function hostProblems(desk: string, host: ts.Expression | undefined, file: ts.SourceFile): string[] {
  const members = host !== undefined && ts.isObjectLiteralExpression(host) ? host.properties : [];
  return members.flatMap((member) => {
    if (!ts.isPropertyAssignment(member) || !/^(?:model|\w+Model)$/u.test(member.name.getText(file))) {
      return [];
    }
    const name = `${desk}.${member.name.getText(file)}`;
    const builds = buildsIn(member.initializer);
    const bare = builds.filter((call) => !call.arguments.some((argument) => ACCOUNT_GUARD.test(argument.getText(file))));
    return [...(builds.length === 0 ? [`${name} builds no model`] : []), ...bare.map(() => `${name} is built without the account's guard`)];
  });
}

/**
 * Each model a desk of `classes` is handed in `source` (a member of its host named `model` or `...Model`), as `Desk.member`, with what is wrong with it: a
 * member that builds no model, or a builder called with no account's guard among its arguments; and a desk that is not built. None when all is well.
 */
function unguardedMemoryModels(source: string, classes: readonly string[]): string[] {
  const file = ts.createSourceFile("sylo.ts", source, ts.ScriptTarget.Latest, true);
  const problems: string[] = [];
  const seen = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && classes.includes(node.expression.text)) {
      seen.add(node.expression.text);
      problems.push(...hostProblems(node.expression.text, node.arguments?.[0], file));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return [...problems, ...classes.filter((desk) => !seen.has(desk)).map((desk) => `${desk} is not built`)];
}

describe("the memory's sweep and its upkeep desks are metered-layer callers", () => {
  const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");
  const desks = [
    "sweep-desk",
    "brief-compose",
    "cleanup-desk",
    "core-memory-desk",
    "know-how-desk",
    "learned-skills-desk",
    "outcome-desk",
    "rejudge-desk",
    "dreaming-desk",
  ];
  const classes = [
    "SweepDesk",
    "BriefComposeDesk",
    "CleanupDesk",
    "CoreMemoryDesk",
    "KnowHowDesk",
    "LearnedSkillsDesk",
    "OutcomeDesk",
    "RejudgeDesk",
    "DreamingDesk",
  ];

  it("keep no day, share or count of their own: the account's guard their models are built on is the one limit", () => {
    for (const desk of desks) {
      expect(read(`apps/edge/src/${desk}.ts`), desk).not.toMatch(
        /SweepDay|UPKEEP_SHARE|sweepCeiling|QUIET_PASSES_PER_DAY|_DAY_CALLS|_DAY_USD|_CALLS_A_DAY|BATCHES_A_DAY/u,
      );
    }
    expect(read("apps/edge/src/sylo.ts")).not.toMatch(/#sweep\.day\(\)/u);
    expect(read("packages/loop/src/extract.ts")).not.toMatch(/sweepCeiling|callsPerDay: 60/u);
  });

  it("have every model built on the account's guard", () => {
    expect(unguardedMemoryModels(read("apps/edge/src/sylo.ts"), classes)).toEqual([]);
  });

  it("sees a desk's model built without the account's guard, or a desk not built at all", () => {
    const source = [
      "new SweepDesk({ model: () => labelModel(env, log, 'background', this.#spend.as(\"mepedia\"), 'reading') });",
      "new OutcomeDesk({ model: () => labelModel(env, log, 'background') });",
      // biome-ignore lint/security/noSecrets: a line of source code, which only looks random to the check.
      'new BriefComposeDesk({ model: () => labelModel(env, log, \'background\', on ? this.#spend.as("mepedia") : this.#desk("brief")) });',
      "new DreamingDesk({ model: () => labelModel(env, log, 'turn', this.#spend.as(\"mepedia\")), checkModel: () => checkModel(env, log, guard) });",
    ].join("\n");
    expect(unguardedMemoryModels(source, ["SweepDesk", "OutcomeDesk", "BriefComposeDesk", "DreamingDesk", "RejudgeDesk"])).toEqual([
      "OutcomeDesk.model is built without the account's guard",
      "DreamingDesk.checkModel is built without the account's guard",
      "RejudgeDesk is not built",
    ]);
  });
});

describe("the note filing (an import's lines, and what your Sylo kept) is a metered-layer caller", () => {
  const read = (path: string): string => readFileSync(join(ROOT, path), "utf8");

  it("takes its model on the account's guard, booked as mepedia, and keeps no count or cap of its own, a day's or a pass's", () => {
    expect(read("apps/edge/src/sylo.ts")).toMatch(/labeller: \(\) => labelModel\(this\.#modelSource\(\), this\.#log, "turn", this\.#spend\.as\("mepedia"\)\)/u);
    for (const path of ["apps/edge/src/notes.ts", "apps/edge/src/note-labels.ts", "packages/loop/src/import-labels.ts"]) {
      expect(read(path)).not.toMatch(/labelCalls|LABEL_CALLS_A_DAY|LABEL_MAX_CALLS|LABEL_COST_CEILING_USD|mayCall/u);
    }
  });
});
