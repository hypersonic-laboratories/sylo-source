// Pod bundles end to end in the per-person object, in workerd (commands spec rules 242 and 243; client protocol rule 1087; apps spec rule 23): in lab a turn drafts, checks and
// installs a skill, an app and a soul, a device that speaks `pod_bundles` is told the registry and reads the files, takes an item out, and the soul applies at once with the
// voice before kept; on the default mode `sylo bundle` is an unknown namespace, the registry says `on: false` and no frame changes anything. The object is `ModesSylo` (vitest.main.ts).
import { evictDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import type { StreamFn } from "@sylo/loop/agent-run";
import { SKILL_PACK } from "@sylo/loop/skill-pack";
import { scriptedModel, textOf } from "@sylo/loop/testing";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { BuiltinSkillsFrame, BundleDataFrame, BundlesFrame, ProfileFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loggedLines } from "./pod-bundles/test-rig.ts";
import type { Sylo } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { replied } from "./test-replied.ts";

const model = vi.hoisted(() => ({ streamFn: undefined as StreamFn | undefined }));
vi.mock("./turn-host.ts", () => ({ turnModel: () => model.streamFn, labelModel: () => undefined }));

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));
const CAPS = ["pod_bundles"];

afterEach(() => {
  vi.restoreAllMocks();
  model.streamFn = undefined;
});

/** A device that said `pod_bundles` (or not), past its sync, in the object `name`. */
async function speaking(name: string, caps: readonly string[] = CAPS): Promise<{ readonly device: Device; readonly synced: ServerFrame[] }> {
  const device = await connect(name, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", ...(caps.length === 0 ? {} : { caps: [...caps] }) });
  return { device, synced: await device.drain() };
}

const registryOf = (frames: readonly ServerFrame[]): BundlesFrame[] => frames.filter((frame): frame is BundlesFrame => frame.type === "bundles");
const dataOf = (frames: readonly ServerFrame[]): BundleDataFrame[] => frames.filter((frame): frame is BundleDataFrame => frame.type === "bundle_data");

let turns = 0;

/** One turn: the person says `text`, the model runs `commands` and then says a reply of its own; what each model call read last. */
async function turn(device: Device, text: string, commands: readonly string[]): Promise<string[]> {
  turns += 1;
  const reply = `Finished ${turns}.`;
  const scripted = scriptedModel([...commands.map((command) => ({ commands: [command] })), { text: [reply] }]);
  model.streamFn = scripted.streamFn;
  device.send({ type: "send", clientMessageId: `m-${turns}`, text });
  await replied(device, reply);
  // A turn the lab moves to the background under load reads a note in place of a result, so each call is given with all it was sent.
  return scripted.calls.map((call) => call.messages.map((message) => textOf(message)).join("\n"));
}

/** A SKILL.md in the layout of the bundle standard (rule 45), safe inside a double-quoted shell text. */
function skillBody(title: string): string {
  const sections = [
    "Before you start\n\nRead the last count.",
    "Count\n\nCount the zebras.",
    "Ask\n\nNothing.",
    "Done when\n\nThey have the count.",
    "Sources\n\nTheir notes.",
    "Better results\n\nKeep it short.",
  ];
  return [`# ${title}`, "Count the zebras once a quarter.", ...sections.map((section) => `## ${section}`)].join("\n\n");
}

describe("in lab", { timeout: 60_000 }, () => {
  it("makes a skill, checks it, installs it, and tells a device the registry and the files, then takes it out when the device says", async () => {
    const name = "pod-lab-skill";
    const { device, synced } = await speaking(name);
    expect(registryOf(synced)).toEqual([{ type: "bundles", on: true, items: [] }]);
    const read = await turn(device, "Make me a skill for my weekly review", [
      "sylo bundle draft --kind skill --id weekly-review",
      "sylo bundle check --id weekly-review",
      "sylo bundle install --draft weekly-review",
      "sylo bundle list",
    ]);
    const all = read.join("\n");
    expect(all).toContain("Draft weekly-review (skill) started from the template");
    expect(all).toContain("is a valid skill");
    expect(all).toContain('Installed skill "Weekly review" (weekly-review, version 1), Made by your Sylo');
    expect(all).toContain('weekly-review: skill "Weekly review", version 1, Made by your Sylo.');
    const told = registryOf(await device.drain()).at(-1);
    expect(told?.items.map((item) => `${item.id}:${item.kind}:${item.source}:${item.outside}`)).toEqual(["weekly-review:skill:made:false"]);

    device.send({ type: "bundle_get", id: "weekly-review" });
    const files = dataOf(await device.drain());
    expect(files.map((file) => file.path)).toContain("SKILL.md");
    expect(files.at(-1)?.last).toBe(true);
    expect(files.every((file) => file.hash === told?.items[0]?.hash)).toBe(true);

    device.send({ type: "bundle_remove", id: "weekly-review" });
    expect(registryOf(await device.drain()).at(-1)).toEqual({ type: "bundles", on: true, items: [] });
    device.send({ type: "bundle_get", id: "weekly-review" });
    expect(dataOf(await device.drain())).toEqual([{ type: "bundle_data", id: "weekly-review", missing: true }]);
  });

  it("names pod_apps_any_client in the welcome of a connection that asked for it, and leaves it out of one that did not", async () => {
    const welcomed = (frames: readonly ServerFrame[]): readonly string[] => frames.flatMap((frame) => (frame.type === "welcome" ? (frame.caps ?? []) : []));
    const asked = await speaking("pod-lab-any-client", ["pod_bundles", "pod_apps_any_client"]);
    expect(welcomed(asked.synced)).toContain("pod_apps_any_client");
    const plain = await speaking("pod-lab-no-any-client", ["pod_bundles"]);
    expect(welcomed(plain.synced)).not.toContain("pod_apps_any_client");
  });

  it("hints a made skill by its words and reads it", async () => {
    const { device } = await speaking("pod-lab-skill-trigger");
    const manifest = JSON.stringify({
      sylo: 1,
      kind: "skill",
      id: "zebra-census",
      version: 1,
      title: "Zebra census",
      subtitle: "Count the zebras",
      description: "Counts the zebras once a quarter.",
      by: "Your Sylo",
      can: ["Count zebras"],
      cannot: ["Send anything"],
      skill: { asks: ["Do the zebra census"], words: ["zebra census", "count zebras"] },
    });
    await turn(device, "Make me a skill for my quarterly zebra census", [
      "sylo bundle draft --kind skill --id zebra-census",
      `sylo bundle put --id zebra-census --path sylo.json --text '${manifest}'`,
      `sylo bundle put --id zebra-census --path SKILL.md --text "${skillBody("Zebra census")}"`,
      "sylo bundle install --draft zebra-census",
    ]);
    const read = await turn(device, "Time for the zebra census", ["sylo skill read --name zebra-census"]);
    expect(read[0]).toContain("sylo skill read --name zebra-census");
    expect(read[1]).toContain("Count the zebras once a quarter.");
  });

  it("outlives the object: after it is evicted a new connection is told the same registry and reads the same files", async () => {
    const name = "pod-lab-restart";
    const { device } = await speaking(name);
    await turn(device, "Make me a skill for my quarterly zebra census", [
      "sylo bundle draft --kind skill --id zebra-census",
      `sylo bundle put --id zebra-census --path SKILL.md --text "${skillBody("Weekly review")}"`,
      "sylo bundle install --draft zebra-census",
    ]);
    const [before] = registryOf(await device.drain()).slice(-1);
    expect(before?.items.map((item) => item.id)).toEqual(["zebra-census"]);
    await evictDurableObject(stubOf(name));
    const { device: again, synced } = await speaking(name);
    expect(registryOf(synced)).toEqual([before]);
    again.send({ type: "bundle_get", id: "zebra-census" });
    const files = dataOf(await again.drain());
    const skill = files.find((file) => file.path === "SKILL.md");
    expect(new TextDecoder().decode(decodeBase64url(skill?.data ?? ""))).toContain("Count the zebras once a quarter.");
  });

  it("installs an app, adds only its a- entry to the person's apps, and takes the entry out with the app", async () => {
    const name = "pod-lab-app";
    const { device } = await speaking(name);
    device.send({
      type: "apps_set",
      apps: [
        { app: "chat", place: "tab" },
        { app: "tasks", place: "tab" },
      ],
    });
    const set = await device.drain();
    const first = set.find((frame) => frame.type === "apps");
    expect(first).toBeDefined();
    const read = await turn(device, "Make me an app", ["sylo bundle draft --kind app --id usage", "sylo bundle install --draft usage"]);
    expect(read.join("\n")).toContain('Installed app "');
    const apps = (await device.drain()).filter((frame) => frame.type === "apps").at(-1);
    expect(apps?.type === "apps" ? apps.apps : undefined).toEqual([
      { app: "chat", place: "tab" },
      { app: "tasks", place: "tab" },
      { app: "a-usage", place: "sidebar" },
    ]);
    device.send({ type: "bundle_remove", id: "usage" });
    const after = await device.drain();
    expect(registryOf(after).at(-1)?.items).toEqual([]);
    const gone = after.filter((frame) => frame.type === "apps").at(-1);
    expect(gone?.type === "apps" ? gone.apps : undefined).toEqual([
      { app: "chat", place: "tab" },
      { app: "tasks", place: "tab" },
    ]);
  });

  it("reads an app's commands from the version installed now, also when their names and flags stayed the same", async () => {
    const { device } = await speaking("pod-lab-app-again");
    const manifest = (version: number, title: string): string =>
      JSON.stringify({
        sylo: 1,
        kind: "app",
        id: "habits",
        version,
        title,
        subtitle: "Tick off each day",
        description: "A small tracker for the habits you want to keep.",
        by: "Your Sylo",
        can: ["Keep your habits on this screen"],
        cannot: ["Reach anything outside it"],
        app: { view: "view/index.html", glyph: "check-circle", place: "sidebar", capabilities: [], tables: { ticks: { fields: { day: { type: "text" } } } } },
      });
    const view = "<!doctype html><html><head><title>Habits</title></head><body><p>Habits</p></body></html>";
    const install = (version: number, title: string): string[] => [
      "sylo bundle draft --kind app --id habits",
      `sylo bundle put --id habits --path sylo.json --text '${manifest(version, title)}'`,
      `sylo bundle put --id habits --path view/index.html --text '${view}'`,
      `sylo bundle install --draft habits${version === 1 ? "" : " --replace"}`,
    ];
    expect((await turn(device, "Make me a tracker", install(1, "Habits"))).at(-1)).toContain('Installed app "Habits"');
    expect((await turn(device, "How do I list them?", ["sylo habits list --help"])).at(-1)).toContain("An action of the app Habits,");
    expect((await turn(device, "Call it Streaks", install(2, "Streaks"))).at(-1)).toContain("Streaks");
    expect((await turn(device, "And now?", ["sylo habits list --help"])).at(-1)).toContain("An action of the app Streaks,");
  });

  it("applies a soul to the profile at once, tells every device, and goes back to the voice before when told", async () => {
    const name = "pod-lab-soul";
    const { device } = await speaking(name);
    device.send({ type: "profile", name: "Pip", character: "hedgehog", personality: "Warm and plain." } as ProfileFrame);
    await device.drain();
    const read = await turn(device, "Give yourself a drier voice", [
      "sylo bundle draft --kind soul --id dry-wit",
      'sylo bundle put --id dry-wit --path SOUL.md --text "Dry and brief. Never gushing."',
      "sylo bundle install --draft dry-wit",
    ]);
    const all = read.join("\n");
    expect(all).toContain("It is your Sylo's voice from the next reply");
    expect(all).toContain("sylo bundle use --previous");
    const profile = (await device.drain()).filter((frame) => frame.type === "profile").at(-1);
    expect(profile).toMatchObject({ type: "profile", name: "Pip", personality: "Dry and brief. Never gushing." });
    const back = await turn(device, "Go back to my old soul", ["sylo bundle use --previous"]);
    expect(back.join("\n")).toContain("earlier voice is back");
    const restored = (await device.drain()).filter((frame) => frame.type === "profile").at(-1);
    expect(restored).toMatchObject({ type: "profile", personality: "Warm and plain." });
  });

  it("installs and switches to a soul for a person who never saved a name, and goes back to the default", async () => {
    const { device } = await speaking("pod-lab-soul-noname");
    const made = await turn(device, "Make me a calm coach", [
      "sylo bundle draft --kind soul --id calm-coach",
      'sylo bundle put --id calm-coach --path SOUL.md --text "Calm and Stoic."',
      "sylo bundle install --draft calm-coach",
    ]);
    expect(made.join("\n")).toContain("It is your Sylo's voice from the next reply");
    const applied = await device.drain();
    expect(applied.filter((frame) => frame.type === "profile")).toEqual([]);
    const back = await turn(device, "Go back to my default soul", ["sylo bundle use --id default"]);
    expect(back.join("\n")).toContain('The soul "Default" is your Sylo\'s voice from the next reply');
    const again = await turn(device, "Use the coach again", ["sylo bundle use --id calm-coach"]);
    expect(again.join("\n")).toContain('The soul "Dry wit" is your Sylo\'s voice from the next reply');
  });
});

describe("outside lab", { timeout: 60_000 }, () => {
  it("answers an app_routine for an app that is not installed as refused, to a device that said pod_app_routines, and keeps nothing", async () => {
    const { device } = await speaking("pod-routine-ghost", ["pod_bundles", "pod_app_routines"]);
    device.send({ type: "app_routine", app: "ghost", version: 1, run: "refresh", intent: "AAAA" });
    const told = (await device.drain()).filter((frame) => frame.type === "app_routines");
    expect(told).toEqual([{ type: "app_routines", app: "ghost", items: [{ run: "refresh", state: "refused" }] }]);
  });

  it("refuses app_routine from a connection that did not say pod_app_routines", async () => {
    const { device } = await speaking("pod-routine-no-cap", ["pod_bundles"]);
    device.send({ type: "app_routine", app: "ghost", version: 1, run: "refresh", intent: "AAAA" });
    expect(await device.drain()).toEqual([{ type: "error", code: "unknown_frame", version: expect.any(String) }]);
  });

  it("is refused the frames, and told none, on a connection that did not say pod_bundles", async () => {
    const { device, synced } = await speaking("pod-no-cap", []);
    expect(registryOf(synced)).toEqual([]);
    device.send({ type: "bundle_get", id: "x" });
    expect(await device.drain()).toEqual([{ type: "error", code: "unknown_frame", version: expect.any(String) }]);
  });
});

const builtinOf = (frames: readonly ServerFrame[]): BuiltinSkillsFrame[] =>
  frames.filter((frame): frame is BuiltinSkillsFrame => frame.type === "builtin_skills");
const BUILTIN_CAPS = ["pod_bundles", "builtin_skills"];
const SKILL = SKILL_PACK[0] as (typeof SKILL_PACK)[number];

describe("the built-in skills (client protocol rule 1096)", { timeout: 60_000 }, () => {
  it("sends builtin_skills in the sync after bundles to a connection that said the capability only", async () => {
    const said = await speaking("pod-builtin-sync", BUILTIN_CAPS);
    const kinds = said.synced.map((frame) => frame.type);
    expect(kinds.indexOf("builtin_skills")).toBeGreaterThan(kinds.indexOf("bundles"));
    const told = builtinOf(said.synced);
    expect(told).toHaveLength(1);
    expect(told[0]?.on).toBe(true);
    expect(told[0]?.items.map((item) => item.id)).toEqual(SKILL_PACK.map((skill) => skill.id));
    const plain = await speaking("pod-builtin-sync", CAPS);
    expect(builtinOf(plain.synced)).toEqual([]);
  });

  it("changes on a set from a full device, tells every connection that said the capability, and keeps it across a new connection", async () => {
    const name = "pod-builtin-set";
    const sender = await speaking(name, BUILTIN_CAPS);
    const other = await speaking(name, BUILTIN_CAPS);
    const bystander = await speaking(name, CAPS);
    sender.device.send({ type: "builtin_skill_set", id: SKILL.id, on: false });
    for (const device of [sender.device, other.device]) {
      const told = builtinOf(await device.drain()).at(-1);
      expect(told?.refused).toBeUndefined();
      expect(told?.items.find((item) => item.id === SKILL.id)?.off).toBe(true);
    }
    expect(builtinOf(await bystander.device.drain())).toEqual([]);
    const later = await speaking(name, BUILTIN_CAPS);
    expect(builtinOf(later.synced)[0]?.items.find((item) => item.id === SKILL.id)?.off).toBe(true);
    sender.device.send({ type: "builtin_skill_set", id: SKILL.id, on: true });
    expect(
      builtinOf(await other.device.drain())
        .at(-1)
        ?.items.some((item) => item.off === true),
    ).toBe(false);
  });

  it("answers a set that kept nothing with refused to the sender alone", async () => {
    const name = "pod-builtin-refused";
    const sender = await speaking(name, BUILTIN_CAPS);
    const other = await speaking(name, BUILTIN_CAPS);
    sender.device.send({ type: "builtin_skill_set", id: "no-such-skill", on: false });
    expect(builtinOf(await sender.device.drain()).at(-1)?.refused).toBe(true);
    expect(builtinOf(await other.device.drain())).toEqual([]);
  });

  it("refuses a set from a connection that did not say the capability as unknown_frame, and changes nothing", async () => {
    const name = "pod-builtin-no-cap";
    const plain = await speaking(name, CAPS);
    plain.device.send({ type: "builtin_skill_set", id: SKILL.id, on: false } as never);
    expect(await plain.device.drain()).toEqual([{ type: "error", code: "unknown_frame", version: expect.any(String) }]);
    const later = await speaking(name, BUILTIN_CAPS);
    expect(builtinOf(later.synced)[0]?.items.some((item) => item.off === true)).toBe(false);
  });

  it("logs a set by type, counts and codes, never the skill's id or title", async () => {
    const logs = vi.spyOn(console, "log");
    const { device } = await speaking("pod-builtin-log", BUILTIN_CAPS);
    device.send({ type: "builtin_skill_set", id: SKILL.id, on: false });
    await device.drain();
    const lines = loggedLines(logs, "podb.builtin");
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((line) => line.frame === "builtin_skill_set" && line.kept === true && line.off === 1)).toBe(true);
    const all = logs.mock.calls.map((call) => String(call[0]));
    expect(all.some((line) => line.includes(SKILL.id) || line.includes(SKILL.title))).toBe(false);
  });
});
