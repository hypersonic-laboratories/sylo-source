// A Hub tool app on your Sylo at home, end to end (the apps spec, rules 15 to 22): the home's own bundle, built from this commit, in the workerd a home ships,
// with a phone chatting through the relay. The person adds an app from a Hub whose seed this test signs, the turn's model calls the app's tool, and the app runs in
// a Dynamic Worker of workerd's own (`LOADER`, ./config.ts). The relay, the keeper and the model are the test's.
//
// What this carries that ./proofs-hub-app.test.ts does not: the real `Sylo` class and its Durable Object between the chat and the sandbox, so the record, the grant, the
// Hub's index and the metered AI call are the real ones. The Hub seed is signed at the start of the run (a seed's head lives 30 days at most), with a test key.

import { cpSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_APPS } from "@sylo/protocol/client/apps";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildOnce, type Frame, type GatewayAnswer, type Home, Phone, startHome, testRoot } from "./test-runtime.ts";
import { until } from "./testing.ts";

const HUB = new URL("../../hub/src/", import.meta.url);
const DAY = 86_400_000;
const ANSWER = '{"decisions":["Ship on Friday"],"steps":[{"what":"Send the notes","who":"Ana","when":"Thursday"}],"questions":["Who pays for the demo?"]}';
const NOTES = "We said Friday. Ana sends the notes Thursday.";
const DECODER = new TextDecoder();
const ENCODER = new TextEncoder();

interface Source {
  readonly folder: "apps";
  readonly name: string;
  readonly authored: Record<string, unknown>;
  readonly files: ReadonlyMap<string, Uint8Array>;
}

/** The Hub's own build and signing, loaded from its source: the test signs the seeds a home reads, as the Hub's tests do. */
async function hub() {
  const [build, catalogue, content, core, head, keys] = await Promise.all(
    ["build.ts", "catalogue.ts", "content.ts", "core.ts", "head.ts", "keys.ts"].map((file) => import(new URL(file, HUB).href)),
  );
  return { build, catalogue, content, core, head, keys };
}

/**
 * An app whose code reaches for the network and counts its calls, to see what the sandbox lets an app do. It is written to get past the Hub's text
 * filter on purpose (the address in two pieces, `fetch` held in a name before it is called): the filter is a weak one, and this proves what holds an app that gets past it.
 */
const PROBE_CODE = `import { WorkerEntrypoint } from "cloudflare:workers";
let calls = 0;
export default class extends WorkerEntrypoint {
  async run(tool) {
    if (tool === "count") { calls += 1; return String(calls); }
    try { const go = fetch; const r = await go("https://" + "example.com/"); return "OPEN " + r.status; } catch (error) { return "REFUSED: " + (error instanceof Error ? error.message : String(error)); }
  }
}
`;
const PROBE_MANIFEST = JSON.stringify({
  manifest: 1,
  tools: [
    { name: "reach", says: "Try to reach a website", about: "Tries to open a website from inside the app and says what happened.", takes: [], output: 400 },
    { name: "count", says: "Count its own calls", about: "Says how many times it has been called since it was loaded.", takes: [], output: 40 },
  ],
  uses: [],
});

/** An app that keeps its own saved items: `op` says what to do with `key` and `value`, and it answers what it did. Its manifest asks for `kv` and nothing else. */
const KEEPER_CODE = `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async run(tool, args, sylo) {
    const kv = sylo.kv;
    if (args.op === "set") { await kv.set(args.key, JSON.parse(args.value)); return "kept " + args.key; }
    if (args.op === "get") { return "read " + JSON.stringify((await kv.get(args.key)) ?? null); }
    if (args.op === "list") { return "keys " + JSON.stringify(await kv.list()); }
    return "unknown op";
  }
}
`;
const KEEPER_MANIFEST = JSON.stringify({
  manifest: 1,
  tools: [
    {
      name: "keep",
      says: "Keep a small saved item",
      about: "Saves, reads and lists small items of its own.",
      takes: [
        { name: "op", about: "set, get or list", max: 10, required: true },
        { name: "key", about: "The item's name", max: 100 },
        { name: "value", about: "The item as JSON", max: 200 },
      ],
      output: 400,
    },
  ],
  uses: [{ api: "kv", why: "To keep its own saved items." }],
});

/**
 * A manifest 2 app (the apps spec, rule 15): its AI is `sylo.ai.ask`, and `sylo.ai(i, x)` is not callable. `mode` picks what it does, and it answers what it saw
 * (the value, or the error's name and message) so a test reads the whole exchange from the phone's chat.
 */
const ASKER_CODE = `import { WorkerEntrypoint } from "cloudflare:workers";
export default class extends WorkerEntrypoint {
  async run(tool, args, sylo) {
    try {
      if (args.mode === "call") { return "called " + String(await sylo.ai("Find the price", "ASKER-DATA")); }
      const value = await sylo.ai.ask("Find the price", args.mode === "bad" ? "ASKER-BAD" : "ASKER-DATA", { schema: { type: "object", properties: { price: { type: "number" } } } });
      return "price " + JSON.stringify(value);
    } catch (error) { return "caught " + (error instanceof Error ? error.name + ":" + error.message : String(error)); }
  }
}
`;
const ASKER_MANIFEST = JSON.stringify({
  manifest: 2,
  tools: [
    {
      name: "ask",
      says: "Find a price in some data",
      about: "Asks the AI for a price as JSON and says what came back.",
      takes: [{ name: "mode", about: "ask, bad or call", max: 10 }],
      output: 400,
    },
  ],
  uses: [{ api: "ai", why: "To find the price in the data." }],
});

interface Hubs {
  /** The app as published, and the probe beside it. */
  readonly published: string;
  /** Meeting notes taken out of the Hub, its code and manifest withdrawn; the probe stays. */
  readonly withdrawn: string;
  /** What a device shows the person when they add each app: the manifest's hash. */
  readonly shown: Readonly<Record<string, string>>;
  readonly bundleHash: string;
}

/** The seeds of the Hubs this test reads, signed with a test key and fresh as of now. */
async function signHubs(): Promise<Hubs> {
  const { build, catalogue, content, core, head, keys } = await hub();
  const base = { catalogue: catalogue.loadCatalogue(), crypto: await core.core(), clay: content.clayNames() };
  const notes = (content.readContent() as { sources: Source[] }).sources.find((each) => each.folder === "apps" && each.name === "meeting-notes");
  if (notes === undefined) {
    throw new Error("no apps/meeting-notes in the Hub's content");
  }
  const probe: Source = {
    ...notes,
    name: "probe",
    authored: { ...notes.authored, id: "probe", app: "probe", title: "Probe", subtitle: "Tries the sandbox", rank: 21 },
    files: new Map([...notes.files, ["app.js", ENCODER.encode(PROBE_CODE)], ["manifest.json", ENCODER.encode(PROBE_MANIFEST)]]),
  };
  const keeper: Source = {
    ...notes,
    name: "keeper",
    authored: { ...notes.authored, id: "keeper", app: "keeper", title: "Keeper", subtitle: "Keeps its own items", rank: 22 },
    files: new Map([...notes.files, ["app.js", ENCODER.encode(KEEPER_CODE)], ["manifest.json", ENCODER.encode(KEEPER_MANIFEST)]]),
  };
  const asker: Source = {
    ...notes,
    name: "asker",
    authored: { ...notes.authored, id: "asker", app: "asker", title: "Asker", subtitle: "Asks for JSON", rank: 23 },
    files: new Map([...notes.files, ["app.js", ENCODER.encode(ASKER_CODE)], ["manifest.json", ENCODER.encode(ASKER_MANIFEST)]]),
  };
  const bundle = build.sha256(notes.files.get("app.js"));
  const manifest = build.sha256(notes.files.get("manifest.json"));
  const issued = Date.now() - 3_600_000;
  const key = keys.testKey("apps", "staging", 1);
  const seedOf = (sources: Source[], withdrawn: unknown[]): string => {
    const built = build.build({ ...base, sources, withdrawn });
    if (!built.ok) {
      throw new Error(built.problems.join("\n"));
    }
    const signed = head.signHead({ key, env: "staging", seq: 1, issued, expires: issued + 30 * DAY, index: keys.unhex(built.indexHash, 32, "the index hash") });
    return JSON.stringify({
      env: "staging",
      keys: [{ generation: 1, publicKey: keys.hex(key.publicKey) }],
      issued,
      head: Buffer.from(signed).toString("base64"),
      index: { hash: built.indexHash, text: built.index },
      blobs: Object.fromEntries([...(built.blobs as Map<string, Uint8Array>)].map(([hash, bytes]) => [hash, Buffer.from(bytes).toString("base64")])),
    });
  };
  const manifestOf = (source: Source): string => build.sha256(source.files.get("manifest.json"));
  return {
    published: seedOf([notes, probe, keeper, asker], []),
    withdrawn: seedOf(
      [probe],
      [
        { hash: bundle, entry: "meeting-notes", why: "security" },
        { hash: manifest, entry: "meeting-notes", why: "security" },
      ],
    ),
    shown: { "meeting-notes": manifestOf(notes), probe: manifestOf(probe), keeper: manifestOf(keeper), asker: manifestOf(asker) },
    bundleHash: bundle,
  };
}

/**
 * A copy of the built home with `seed` as its Hub (the build carries the checked-in staging seed, whose head runs out in 30 days) and a line in the log for each
 * isolate name the sandbox hands the loader, the one thing a test cannot read from outside. Each is replaced once or the copy is refused, so a source that moves
 * fails here and not quietly.
 */
function withHub(built: { bundle: string; config: string }, root: string, name: string, seed: string): { bundle: string; config: string } {
  const bundle = join(root, name);
  cpSync(built.bundle, bundle, { recursive: true });
  const file = join(bundle, "home-worker.js");
  let code = readFileSync(file, "utf8");
  const swap = (from: string | RegExp, to: string): void => {
    const next = code.replace(from, () => to);
    if (next === code) {
      throw new Error(`the home's bundle has no ${String(from)}`);
    }
    code = next;
  };
  // The bundle carries each environment's seed (one `HUB_SEED_TEXT` per module, renamed apart); the home here is on staging, so staging's is the one replaced.
  const before = code;
  code = code.replace(/^var (HUB_SEED_TEXT\d*) = `\{"env":"staging",.*`;$/m, (_line, seedName: string) => `var ${seedName} = ${JSON.stringify(seed)};`);
  if (code === before) {
    throw new Error("the home's bundle has no staging seed");
  }
  swap(
    "loader.get(isolateName(person, app), ",
    'loader.get(((n) => (console.log(JSON.stringify({ event: "test.isolate", name: n })), n))(isolateName(person, app)), ',
  );
  writeFileSync(file, code);
  return { bundle, config: join(bundle, "config.capnp") };
}

/** OpenRouter's stream for a reply that calls `sylo` with `command`. */
function commandStream(command: string): Uint8Array {
  const events = [
    {
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name: "sylo", arguments: JSON.stringify({ command }) } }],
          },
        },
      ],
    },
    { choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 12, completion_tokens: 1, cost: 0.001 } },
  ];
  return ENCODER.encode(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
}

function stream(text: string): Uint8Array {
  const events = [
    { choices: [{ index: 0, delta: { role: "assistant", content: text } }] },
    { choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 12, completion_tokens: 1, cost: 0.001 } },
  ];
  return ENCODER.encode(`${events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")}data: [DONE]\n\n`);
}

interface Message {
  readonly role: string;
  readonly content?: unknown;
}

function textOfContent(content: unknown): string {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content) ? content.map((part) => (part as { text?: string }).text ?? "").join("") : "";
}

/** What the person's Sylo's model is asked: the command to call once per message, and what the tool answered, read back from the model's next request. */
class Script {
  command = "";
  /** What the tool answered, as the model read it, per message sent. */
  readonly read: string[] = [];
  /** The background-role requests whose body held `<notes>`: the app's own AI calls. */
  readonly aiCalls: { readonly request: Frame; readonly body: string }[] = [];

  answer = (request: Frame, body: Uint8Array): GatewayAnswer => {
    const text = DECODER.decode(body);
    if (request.role === "embedding") {
      return { status: 200, body: ENCODER.encode(JSON.stringify({ vectors: [] })) };
    }
    if (request.role === "background") {
      if (text.includes("ASKER-DATA") || text.includes("ASKER-BAD")) {
        this.aiCalls.push({ request, body: text });
        return { status: 200, body: stream(text.includes("ASKER-BAD") ? "not json at all" : '{"price": 12.5}') };
      }
      if (text.includes("<notes>")) {
        this.aiCalls.push({ request, body: text });
        return { status: 200, body: stream(ANSWER) };
      }
      return { status: 200, body: stream("ok") };
    }
    const messages = (JSON.parse(text) as { messages: Message[] }).messages;
    const lastUser = messages.map((message) => message.role).lastIndexOf("user");
    const result = messages.findIndex((message, at) => at > lastUser && message.role === "tool");
    if (result < 0) {
      return { status: 200, body: commandStream(this.command) };
    }
    this.read.push(textOfContent(messages[result]?.content));
    return { status: 200, body: stream("Done.") };
  };
}

const withApps = (...apps: string[]) => [...DEFAULT_APPS, ...apps.map((app) => ({ app, place: "hidden" as const }))];

describe("a Hub tool app on your Sylo at home, through the phone's chat", () => {
  const root = testRoot();
  let built: ReturnType<typeof buildOnce>;
  let hubs: Hubs;
  const running: Home[] = [];
  /** What a device shows for the apps it lists: only those, as the record keeps nothing for an app it does not list. */
  const shownFor = (apps: readonly string[]): Record<string, string> => Object.fromEntries(Object.entries(hubs.shown).filter(([app]) => apps.includes(app)));

  beforeAll(async () => {
    built = buildOnce(root);
    hubs = await signHubs();
  }, 120_000);

  afterAll(async () => {
    await Promise.all(running.map((each) => each.stop()));
    rmSync(root, { recursive: true, force: true });
  });

  /** A home on `seed`, its phone connected, and the person's apps set to `apps`. */
  async function started(name: string, seed: string, script: Script, options: { loader?: boolean; apps?: string[] } = {}) {
    const copy = withHub(built, root, name, seed);
    if (options.loader === false) {
      const config = readFileSync(copy.config, "utf8");
      const without = config.replace('    (name = "LOADER", workerLoader = ()),\n', "");
      if (without === config) {
        throw new Error("the home's configuration has no loader binding to take out");
      }
      writeFileSync(copy.config, without);
    }
    const home = await startHome(root, copy);
    running.push(home);
    home.relay.answer = script.answer;
    const phone = await Phone.open(home.world, home.relay);
    await phone.connect();
    const newest = (): Frame | undefined => phone.inner.filter((each) => each.type === "apps").at(-1);
    const listed = (): string[] => ((newest()?.apps ?? []) as { app: string }[]).map((entry) => entry.app);
    // The record is told when it is written and again once the Hub is read, with how each added app stands: only then can one be called.
    const stands = (): boolean => {
      const standing = (newest()?.hub ?? {}) as Record<string, unknown>;
      return newest() !== undefined && listed().every((app) => DEFAULT_APPS.some((entry) => entry.app === app) || standing[app] !== undefined);
    };
    const apps = options.apps ?? ["meeting-notes", "probe"];
    phone.say({ type: "apps_set", apps: withApps(...apps), shown: shownFor(apps) });
    await until(stands, 20_000, "how the added apps stand");
    let sent = 0;
    const say = async (command: string, tries = script.read.length): Promise<string> => {
      script.command = command;
      sent += 1;
      phone.say({ type: "send", clientMessageId: `m-${sent}`, text: `Run ${command}` });
      await until(() => script.read.length > tries, 30_000, "the tool's answer, read by the model");
      return script.read[tries] ?? "";
    };
    return { home, phone, say, listed, stands, script };
  }

  const isolates = (home: Home): string[] => home.logs().flatMap((line) => (line.event === "test.isolate" ? [String(line.name)] : []));

  it("answers the model's call of the tool, its AI call going out the gateway as the home's paid calls do", async () => {
    const script = new Script();
    const { home, phone, say } = await started("answers", hubs.published, script);
    const read = await say(`sylo meeting-notes summarize --notes "${NOTES}"`);
    expect(read).toContain("Ship on Friday");
    expect(read).toContain("Send the notes (Ana, Thursday)");
    expect(read).toContain("Who pays for the demo?");
    // One metered call left the home, by the gateway's background role: the notes as data between tags, never in the instruction.
    expect(script.aiCalls).toHaveLength(1);
    expect(script.aiCalls[0]?.request).toMatchObject({ role: "background" });
    expect(script.aiCalls[0]?.body).toContain(`<notes>\\n${NOTES}\\n</notes>`);
    const run = home.logs().find((line) => line.event === "hubapp.run" && line.app === "meeting-notes");
    expect(run).toMatchObject({ app: "meeting-notes", tool: "summarize", ok: true, ai: 1, tasks: 0 });
    phone.close();
  }, 120_000);

  it("gives an app no network: a fetch from the app is refused by the runtime, in the real class's sandbox", async () => {
    const script = new Script();
    const { phone, say } = await started("network", hubs.published, script);
    const read = await say("sylo probe reach");
    expect(read).toMatch(/REFUSED: .*not permitted to access the internet/);
    expect(read).not.toContain("OPEN");
    phone.close();
  }, 120_000);

  it("names an isolate for the person, the app and its code: one person's calls share it, and another account's home names another", async () => {
    const ana = new Script();
    const first = await started("ana", hubs.published, ana);
    expect(await first.say("sylo probe count")).toContain("1");
    expect(await first.say("sylo probe count")).toContain("2");
    expect(await first.say("sylo meeting-notes summarize --notes x")).toContain("Ship on Friday");
    const [counted, again, notes] = isolates(first.home);
    expect(counted).toBe(again);
    expect(notes).not.toBe(counted);
    const [person, app, hash] = (counted ?? "").split(":");
    expect(app).toBe("probe");
    expect(person).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(notes).toBe(`${person}:meeting-notes:${hubs.bundleHash}`);
    first.phone.close();
    // A second account's home runs the same app of the same Hub: a different object, so a different name, and its count starts over.
    const bo = new Script();
    const second = await started("bo", hubs.published, bo);
    expect(await second.say("sylo probe count")).toContain("1");
    const [other] = isolates(second.home);
    expect(other?.split(":")[1]).toBe("probe");
    expect(other?.split(":")[2]).toBe(hash);
    expect(other?.split(":")[0]).toMatch(/^[0-9a-f]{64}$/);
    expect(other?.split(":")[0]).not.toBe(person);
    expect(second.home.world.accountText).not.toBe(first.home.world.accountText);
    second.phone.close();
  }, 180_000);

  it("pod.kv-roundtrip: an app that keeps its own items sets one, reads it back in a second call, lists it, and has nothing after Remove and Add again", async () => {
    const script = new Script();
    const { home, phone, say, listed, stands } = await started("kv", hubs.published, script, { apps: ["keeper"] });
    expect(await say("sylo keeper keep --op set --key price --value '{\"usd\":41.5}'")).toContain("kept price");
    expect(await say("sylo keeper keep --op get --key price")).toContain('read {"usd":41.5}');
    expect(await say("sylo keeper keep --op list")).toContain('keys ["price"]');
    const ran = home.logs().filter((line) => line.event === "hubapp.kv");
    expect(ran.map((line) => line.outcome)).toContain("committed");
    // Neither the key nor the value is in a log line.
    expect(JSON.stringify(home.logs())).not.toContain("41.5");
    phone.say({ type: "apps_set", apps: withApps(), shown: {} });
    await until(() => !listed().includes("keeper"), 20_000, "the record without the app");
    // The wipe runs when the desk reads the record again: a moment after the record moves.
    await until(() => home.logs().some((line) => line.event === "hubapp.kv" && line.outcome === "wiped"), 20_000, "the app's saved items wiped");
    phone.say({ type: "apps_set", apps: withApps("keeper"), shown: shownFor(["keeper"]) });
    await until(() => listed().includes("keeper") && stands(), 20_000, "the record with the app again, and how it stands");
    expect(await say("sylo keeper keep --op list")).toContain("keys []");
    phone.close();
  }, 180_000);

  it("ai.manifest-shape: a manifest 2 app asks for JSON with sylo.ai.ask, the gateway gets the schema, a bad answer is SyloError:invalid with one request, and sylo.ai(i, x) is not callable", async () => {
    const script = new Script();
    const { home, phone, say } = await started("asker", hubs.published, script, { apps: ["asker"] });
    expect(await say("sylo asker ask --mode ask")).toContain('price {"price":12.5}');
    // One metered call left the home by the background role, holding the schema in its strict form and the app's words only.
    expect(script.aiCalls).toHaveLength(1);
    expect(script.aiCalls[0]?.request).toMatchObject({ role: "background" });
    expect(script.aiCalls[0]?.body).toContain('"strict":true');
    expect(script.aiCalls[0]?.body).toContain('"additionalProperties":false');
    expect(script.aiCalls[0]?.body).toContain("Find the price");
    // An answer that is not JSON reaches the app as invalid, and was asked for once.
    expect(await say("sylo asker ask --mode bad")).toContain("caught SyloError:invalid");
    expect(script.aiCalls).toHaveLength(2);
    // The old call is not there for this app.
    const read = await say("sylo asker ask --mode call");
    expect(read).toContain("caught");
    expect(read).not.toContain("called");
    expect(script.aiCalls).toHaveLength(2);
    const run = home.logs().filter((line) => line.event === "hubapp.run" && line.app === "asker");
    expect(run.map((line) => line.ok)).toEqual([true, true, true]);
    expect(run[1]).toMatchObject({ ai: 1, ai_refused: 1, ai_code: "invalid" });
    phone.close();
  }, 180_000);

  it("deletes an app the Hub withdrew from the person's apps, and the devices are told", async () => {
    const script = new Script();
    const { phone, listed } = await started("withdrawn", hubs.withdrawn, script);
    await until(() => !listed().includes("meeting-notes") && listed().includes("probe"), 20_000, "the record without the withdrawn app");
    expect(listed().filter((app) => !DEFAULT_APPS.some((entry) => entry.app === app))).toEqual(["probe"]);
    phone.close();
  }, 120_000);

  it("refuses plainly where the runtime has no loader, and the rest of the chat carries on", async () => {
    const script = new Script();
    const { home, phone, say } = await started("no-loader", hubs.published, script, { loader: false });
    const read = await say(`sylo meeting-notes summarize --notes "${NOTES}"`);
    expect(read).toContain("Hub apps do not run on this server yet.");
    expect(script.aiCalls).toEqual([]);
    expect(home.logs().filter((line) => line.event === "test.isolate")).toEqual([]);
    // Nothing crashed: the turn ended with the model's reply, and a second call is refused the same way.
    await until(() => phone.inner.some((frame) => frame.type === "message" && JSON.stringify(frame).includes("Done.")), 20_000, "the turn's reply");
    expect(await say("sylo probe count")).toContain("Hub apps do not run on this server yet.");
    phone.close();
  }, 120_000);
});
