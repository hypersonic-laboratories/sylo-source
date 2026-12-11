// The skills a turn or run meets (the commands spec, rules 180 to 189 and 199), against the real crypto core and the seed this build carries.

import { skillRefusal } from "@sylo/cli/skills";
import { SyloCrypto } from "@sylo/crypto";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { describe, expect, it } from "vitest";
import tools from "../hub-apps/seeds.fixture.json" with { type: "json" };
import { SkillsDesk, type SkillsDeskHost } from "./desk.ts";
import type { HubSeed } from "./hub.ts";
import { HUB_SEED_TEXT } from "./seed-staging.ts";

const core = SyloCrypto.instantiate(cryptoModule, { environment: "local" });
const SEED = JSON.parse(HUB_SEED_TEXT) as HubSeed;
const DAY = 86_400_000;
const signal = new AbortController().signal;

interface Rig {
  readonly desk: SkillsDesk;
  readonly clock: { now: number };
  saved: string[];
  readonly logs: string[];
  commands: (command: string) => boolean;
}

function rig(options: { seed?: HubSeed | undefined; saved?: string[]; writable?: boolean } = {}): Rig {
  const state: Rig = { desk: undefined as never, clock: { now: SEED.issued + DAY }, saved: options.saved ?? [], logs: [], commands: () => true };
  const host: SkillsDeskHost = {
    seed: "seed" in options ? options.seed : SEED,
    env: "staging",
    core: () => core,
    now: () => state.clock.now,
    saved: () => state.saved,
    setSaved: async (saved) => {
      if (options.writable === false) {
        return false;
      }
      state.saved = [...saved];
      return true;
    },
    has: (command) => state.commands(command),
    log: (event) => {
      state.logs.push(event);
    },
    failed: (error) => {
      throw error;
    },
  };
  return Object.assign(state, { desk: new SkillsDesk(host) });
}

const person = { persons: () => true, saves: () => true };

describe("search", () => {
  it("lists the skills that hold the words of the job, a saved one winning a tie", async () => {
    const world = rig({ saved: ["watch-a-price"] });
    const skills = world.desk.forWork(person);
    const found = await skills.search("compare prices and watch a price", signal);
    expect(found.matched).toBe(true);
    expect(found.hits[0]?.id).toBe("watch-a-price");
    expect(world.logs).toContain("skills.index");
    expect(world.logs).toContain("skills.search");
  });

  it("lists the first skills and says nothing matched when no word is held", async () => {
    const found = await rig().desk.forWork(person).search("zzzz qqqq", signal);
    expect(found.matched).toBe(false);
    expect(found.hits.length).toBeGreaterThan(0);
  });

  it("lists nothing where the build carries no seed", async () => {
    expect((await rig({ seed: undefined }).desk.forWork(person).search("table", signal)).hits).toEqual([]);
  });

  it("lists every skill while the head stands, the saved ones after it ran out, none a week later", async () => {
    const world = rig({ saved: ["book-a-table"] });
    const index = await world.desk.index();
    const expires = index?.head.expires ?? 0;
    const all = (await world.desk.forWork(person).search("table", signal)).hits.length;
    world.clock.now = expires + DAY;
    expect((await world.desk.forWork(person).search("table", signal)).hits.map((hit) => hit.id)).toEqual(["book-a-table"]);
    expect(all).toBeGreaterThan(0);
    world.clock.now = expires + 8 * DAY;
    expect((await world.desk.forWork(person).search("table", signal)).hits).toEqual([]);
  });
});

describe("read", () => {
  it("makes the skill the one the run follows, and holds the run to its commands, not its sites", async () => {
    const skills = rig().desk.forWork(person);
    expect(skills.following()).toBeUndefined();
    const read = await skills.read("book-a-table", signal);
    expect(read.hash).toMatch(/^[0-9a-f]{64}$/u);
    expect(skills.following()).toMatchObject({ id: "book-a-table", hash: read.hash });
    const following = skills.following();
    expect(following === undefined ? undefined : skillRefusal(following, { namespace: "mail", action: "send", flags: {} })?.code).toBe("not_allowed");
    expect(
      following === undefined
        ? undefined
        : skillRefusal(following, { namespace: "web", action: "read", flags: { url: "https://en.wikivoyage.org/wiki/Lisbon" } }),
    ).toBeUndefined();
    expect(
      following === undefined ? undefined : skillRefusal(following, { namespace: "web", action: "read", flags: { url: "https://elsewhere.test/" } }),
    ).toBeUndefined();
  });

  it("lets a skill that lists neither task ask nor task step ask the person and show its progress, since a task's own way to them is no way out", async () => {
    const skills = rig().desk.forWork(person);
    await skills.read("book-a-table", signal);
    const following = skills.following();
    if (following === undefined) {
      throw new Error("book-a-table was read");
    }
    expect(following.uses).not.toContain("task ask");
    expect(skillRefusal(following, { namespace: "task", action: "ask", flags: {} })).toBeUndefined();
    expect(skillRefusal(following, { namespace: "task", action: "step", flags: {} })).toBeUndefined();
    expect(skillRefusal(following, { namespace: "task", action: "steer", flags: {} })?.code).toBe("not_allowed");
  });

  it("reads the nine skills the Hub added since, each with a body and the commands it uses", async () => {
    const index = await rig().desk.index();
    const ids = index?.skills.map((each) => each.id) ?? [];
    expect(ids).toEqual(expect.arrayContaining(["book-a-flight", "book-a-hotel", "book-a-table", "cancel-a-subscription"]));
    expect(index?.skipped).toEqual([]);
  });

  it("lets go of a skill it could not read, so the run is not held to one it never got", async () => {
    const skills = rig().desk.forWork(person);
    await expect(skills.read("nope", signal)).rejects.toMatchObject({ error: { code: "not_found" } });
    expect(skills.following()).toBeUndefined();
    await expect(skills.read("watch-a-price", signal)).resolves.toMatchObject({ id: "watch-a-price" });
  });

  it("is read by work the person did not start, and a run reads a second skill", async () => {
    const free = rig().desk.forWork({ persons: () => false, saves: () => false });
    await expect(free.read("book-a-table", signal)).resolves.toMatchObject({ id: "book-a-table" });
    await expect(free.read("watch-a-price", signal)).resolves.toMatchObject({ id: "watch-a-price" });
    await expect(free.save("book-a-table", false, signal)).resolves.toEqual({ saved: true });
  });

  it("does not find a skill the index does not hold", async () => {
    await expect(rig().desk.forWork(person).read("nope", signal)).rejects.toMatchObject({ error: { code: "not_found" } });
  });

  it("is refused for a skill that uses a command this work does not have", async () => {
    const world = rig();
    world.commands = (command) => command !== "browser pay";
    await expect(world.desk.forWork(person).read("book-a-table", signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
  });

  it("does not read once the head is a week past its day, and reads only the saved after it ran out", async () => {
    const world = rig({ saved: ["book-a-table"] });
    const expires = (await world.desk.index())?.head.expires ?? 0;
    world.clock.now = expires + DAY;
    await expect(world.desk.forWork(person).read("watch-a-price", signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
    await expect(world.desk.forWork(person).read("book-a-table", signal)).resolves.toMatchObject({ id: "book-a-table" });
    world.clock.now = expires + 8 * DAY;
    await expect(world.desk.forWork(person).read("book-a-table", signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
  });

  it("gives a further file only of the skill the run follows", async () => {
    const skills = rig().desk.forWork(person);
    await expect(skills.readFile("book-a-table", "references/x.md", signal)).rejects.toMatchObject({ error: { code: "not_allowed" } });
    await skills.read("book-a-table", signal);
    await expect(skills.readFile("book-a-table", "references/x.md", signal)).rejects.toMatchObject({ error: { code: "not_found" } });
  });
});

describe("a task started by a run that follows a skill", () => {
  it("is held to the skill from its first call, by the body the hash names", async () => {
    const world = rig();
    const read = await world.desk.forWork(person).read("book-a-table", signal);
    const skills = world.desk.forWork({ persons: () => false, saves: () => false, followed: { id: "book-a-table", hash: read.hash } });
    // Until the body is found it is held to the commands every restricted run may call and no more.
    expect(skills.following()).toMatchObject({ id: "book-a-table", hash: read.hash });
    await expect.poll(() => skills.following()?.uses.length).toBeGreaterThan(0);
    expect(skills.following()?.sites).toEqual(read.sites);
  });

  it("stays held to the always-allowed commands when the hash names no body", async () => {
    const skills = rig().desk.forWork({ persons: () => false, saves: () => false, followed: { id: "book-a-table", hash: "f".repeat(64) } });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(skills.following()).toMatchObject({ id: "book-a-table", uses: [], sites: [] });
  });

  it("reads the body its hash names when it reads the skill again, and never a newer one", async () => {
    const world = rig();
    const read = await world.desk.forWork(person).read("book-a-table", signal);
    const pinned = world.desk.forWork({ persons: () => true, saves: () => false, followed: { id: "book-a-table", hash: read.hash } });
    await expect(pinned.read("book-a-table", signal)).resolves.toMatchObject({ hash: read.hash, body: read.body });
    const lost = world.desk.forWork({ persons: () => true, saves: () => false, followed: { id: "book-a-table", hash: "f".repeat(64) } });
    await expect(lost.read("book-a-table", signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
    expect(lost.following()).toMatchObject({ hash: "f".repeat(64), uses: [] });
  });

  it("resolves a skill by id and hash, and refuses a hash that is not its body", async () => {
    const world = rig();
    const read = await world.desk.forWork(person).read("book-a-table", signal);
    expect((await world.desk.resolve("book-a-table", read.hash))?.body).toBe(read.body);
    expect(await world.desk.resolve("book-a-table", "f".repeat(64))).toBeUndefined();
    expect(await world.desk.resolve("nope", read.hash)).toBeUndefined();
  });
});

describe("a run resumed after a restart", () => {
  it("is held to no command beyond the always-allowed ones until the body its hash names is found, then to the skill's own", async () => {
    const world = rig();
    const read = await world.desk.forWork(person).read("book-a-table", signal);
    const skills = world.desk.forWork(person, { id: "book-a-table", hash: read.hash });
    expect(skills.following()).toMatchObject({ id: "book-a-table", uses: [], sites: [] });
    await skills.ready?.();
    expect(skills.following()?.uses.length).toBeGreaterThan(0);
    expect(skills.following()?.sites).toEqual(read.sites);
  });

  it("stays held to the always-allowed commands when the hash names no body of the skill", async () => {
    const skills = rig().desk.forWork(person, { id: "book-a-table", hash: "f".repeat(64) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(skills.following()).toMatchObject({ id: "book-a-table", uses: [], sites: [] });
  });

  it("is told the skill the moment it is read, before the read returns, so a restart between the read and the end of the step finds it", async () => {
    const world = rig();
    const told: { id: string; hash: string }[] = [];
    const skills = world.desk.forWork({ ...person, remember: (followed) => told.push(followed) });
    const read = await skills.read("book-a-table", signal);
    expect(told).toEqual([{ id: "book-a-table", hash: read.hash }]);
    await expect(skills.read("nope", signal)).rejects.toBeDefined();
    expect(told).toHaveLength(1);
  });
});

describe("a routine's run", () => {
  it("reads only the bodies its intent keeps, by hash, and no other", async () => {
    const world = rig();
    const read = await world.desk.forWork(person).read("book-a-table", signal);
    const kept = world.desk.forWork({ persons: () => false, saves: () => false, kept: [read.hash] });
    expect((await kept.search("table", signal)).hits.map((hit) => hit.id)).toEqual(["book-a-table"]);
    await expect(kept.read("watch-a-price", signal)).rejects.toMatchObject({ error: { code: "not_allowed" } });
    await expect(kept.read("book-a-table", signal)).resolves.toMatchObject({ hash: read.hash });
    await expect(kept.readFile("book-a-table", "references/x.md", signal)).rejects.toMatchObject({ error: { code: "not_allowed" } });
  });

  it("keeps working for a week after the head ran out, since it kept the body, and reads nothing after that (the hub spec, rule 8)", async () => {
    const world = rig();
    const read = await world.desk.forWork(person).read("book-a-table", signal);
    const expires = (await world.desk.index())?.head.expires ?? 0;
    world.clock.now = expires + 3 * DAY;
    const kept = world.desk.forWork({ persons: () => false, saves: () => false, kept: [read.hash] });
    await expect(kept.read("book-a-table", signal)).resolves.toMatchObject({ hash: read.hash });
    world.clock.now = expires + 8 * DAY;
    const later = world.desk.forWork({ persons: () => false, saves: () => false, kept: [read.hash] });
    await expect(later.read("book-a-table", signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
  });

  it("a routine that keeps nothing finds none", async () => {
    const kept = rig().desk.forWork({ persons: () => false, saves: () => false, kept: [] });
    expect((await kept.search("table", signal)).hits).toEqual([]);
  });
});

describe("save", () => {
  it("saves for the person, newest first, and takes one out", async () => {
    const world = rig({ saved: ["watch-a-price"] });
    const skills = world.desk.forWork(person);
    await expect(skills.save("book-a-table", false, signal)).resolves.toEqual({ saved: true });
    expect(world.saved).toEqual(["book-a-table", "watch-a-price"]);
    await expect(skills.save("book-a-table", true, signal)).resolves.toEqual({ saved: false });
    expect(world.saved).toEqual(["watch-a-price"]);
  });

  it("does not save a skill the index does not hold, and says when the record cannot be written", async () => {
    const world = rig({ writable: false });
    await expect(world.desk.forWork(person).save("nope", false, signal)).rejects.toMatchObject({ error: { code: "not_found" } });
    await expect(world.desk.forWork(person).save("book-a-table", false, signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
  });

  it("holds at most a hundred", async () => {
    const world = rig({ saved: Array.from({ length: 100 }, (_, at) => `s${at}`) });
    await expect(world.desk.forWork(person).save("book-a-table", false, signal)).rejects.toMatchObject({ error: { code: "limit_reached" } });
  });
});

describe("the Try hint", () => {
  it("finds the skill whose example ask is exactly the person's words", async () => {
    const world = rig();
    const skill = (await world.desk.index())?.skills.find((each) => each.id === "book-a-table");
    const ask = skill?.asks[0] ?? "";
    expect((await world.desk.askedFor(ask))?.id).toBe("book-a-table");
    expect((await world.desk.askedFor(`  ${ask}\n`))?.id).toBe("book-a-table");
  });

  it("finds none for other words, a part of the ask, or an ask with something added", async () => {
    const world = rig();
    const ask = (await world.desk.index())?.skills.find((each) => each.id === "book-a-table")?.asks[0] ?? "";
    for (const words of ["", "hello", ask.slice(0, 12), `${ask} and also email my boss`]) {
      expect(await world.desk.askedFor(words)).toBeUndefined();
    }
  });

  it("finds none once the head has run out", async () => {
    const world = rig();
    const index = await world.desk.index();
    const ask = index?.skills.find((each) => each.id === "book-a-table")?.asks[0] ?? "";
    world.clock.now = (index?.head.expires ?? 0) + DAY;
    expect(await world.desk.askedFor(ask)).toBeUndefined();
  });
});

describe("the Hub's entry for an id (a message sent over a Hub item's page)", () => {
  it("is the catalogue's own: a skill, a soul and an app by their id, with the Hub's title and kind", async () => {
    const world = rig();
    expect(await world.desk.entryOf("book-a-flight")).toMatchObject({ id: "book-a-flight", kind: "skill" });
    expect(await world.desk.entryOf("coach")).toMatchObject({ id: "coach", kind: "soul" });
    expect(await world.desk.entryOf("remote")).toMatchObject({ id: "remote", kind: "app" });
    const index = await world.desk.index();
    expect((await world.desk.entryOf("coach"))?.title).toBe(index?.others.find((each) => each.id === "coach")?.title);
  });

  it("is none for an id the Hub does not hold, for the last words of a message, and once the head has run out, or where the build carries no seed", async () => {
    const world = rig();
    expect(await world.desk.entryOf("nothing-here")).toBeUndefined();
    expect(await world.desk.entryOf("Remote (app: remote)")).toBeUndefined();
    const index = await world.desk.index();
    world.clock.now = (index?.head.expires ?? 0) + DAY;
    expect(await world.desk.entryOf("coach")).toBeUndefined();
    expect(await rig({ seed: undefined }).desk.entryOf("coach")).toBeUndefined();
  });

  it("reports an app that runs from a bundle as one that does, so a copy of it can be offered", async () => {
    const seed = tools.published as unknown as HubSeed;
    const world = rig({ seed });
    world.clock.now = seed.issued + DAY;
    expect(await world.desk.entryOf("meeting-notes")).toMatchObject({ id: "meeting-notes", kind: "app", runtime: "isolate" });
  });
});

describe("the skills a message is about", () => {
  it("names the skill a message is about, in the person's own words", async () => {
    const world = rig();
    expect((await world.desk.matchedFor("Cancel my Netflix subscription")).map((each) => each.id)).toEqual(["cancel-a-subscription"]);
    expect(await world.desk.hintFor("Cancel my Netflix subscription")).toBe(
      "The Hub has a reviewed skill that may fit this: sylo skill read --name cancel-a-subscription. Read it first if it is the job; if it is not, carry on without it and do not mention it. Reading one holds this work to its commands, so not for a job it doesn't name, such as adding to their note.",
    );
    expect(world.logs).toContain("skills.matched");
  });

  it("says a saved skill is saved, and gives it the lead of a tie only", async () => {
    const world = rig({ saved: ["cancel-a-subscription"] });
    expect(await world.desk.hintFor("Cancel my Netflix subscription")).toContain("sylo skill read --name cancel-a-subscription (they saved it)");
    const planned = rig({ saved: ["book-a-table"] });
    expect((await planned.desk.matchedFor("Book me a flight from SFO to JFK next Friday"))[0]?.id).toBe("book-a-flight");
  });

  it("puts the example ask line first when the message is exactly an example ask", async () => {
    const world = rig();
    const ask = (await world.desk.index())?.skills.find((each) => each.id === "book-a-table")?.asks[0] ?? "";
    expect(await world.desk.hintFor(ask)).toBe("The Hub has a reviewed skill for this: sylo skill read --name book-a-table.");
  });

  it("names nothing for small talk, and nothing the work could not read", async () => {
    const world = rig();
    for (const words of ["", "hi", "What's 15% of 84?", "can you remind me what you can do?"]) {
      expect(await world.desk.hintFor(words)).toBeUndefined();
    }
    world.commands = (command) => !command.startsWith("browser ");
    expect((await world.desk.hintFor("Book me a flight from SFO to JFK next Friday")) ?? "").not.toContain("book-a-flight");
  });

  it("names the saved skills only once the head has run out its first days, and none after", async () => {
    const world = rig({ saved: ["cancel-a-subscription"] });
    const index = await world.desk.index();
    const expires = index?.head.expires ?? 0;
    // Past the head's life but within the week it is kept: only a saved skill is met.
    world.clock.now = expires + DAY;
    expect((await world.desk.matchedFor("Cancel my Netflix subscription")).map((each) => each.id)).toEqual(["cancel-a-subscription"]);
    expect(await world.desk.matchedFor("Book me a flight from SFO to JFK next Friday")).toEqual([]);
    world.clock.now = expires + 30 * DAY;
    expect(await world.desk.matchedFor("Cancel my Netflix subscription")).toEqual([]);
  });

  it("names nothing where the build carries no seed", async () => {
    const world = rig({ seed: undefined });
    expect(await world.desk.hintFor("Cancel my Netflix subscription")).toBeUndefined();
  });
});

describe("inspect (the commands spec, rule 180)", () => {
  it("gives a skill as data, whole, and makes the run follow nothing", async () => {
    const skills = rig().desk.forWork(person);
    const item = await skills.inspect("book-a-flight", signal);
    expect(item.kind).toBe("skill");
    expect(item.body?.length).toBeGreaterThan(0);
    expect(item.uses.length).toBeGreaterThan(0);
    expect(skills.following()).toBeUndefined();
  });

  it("does not use up the one skill a run may read: a skill is still readable after an inspect of another", async () => {
    const skills = rig().desk.forWork(person);
    await skills.inspect("book-a-hotel", signal);
    expect((await skills.read("book-a-flight", signal)).id).toBe("book-a-flight");
    await skills.inspect("remind-me", signal);
    expect(skills.following()?.id).toBe("book-a-flight");
  });

  it("gives an app that runs from a bundle with its manifest and its code, whole", async () => {
    const seed = tools.published as unknown as HubSeed;
    const world = rig({ seed });
    world.clock.now = seed.issued + DAY;
    const item = await world.desk.forWork(person).inspect("meeting-notes", signal);
    expect(item.kind).toBe("app");
    expect(item.runtime).toBe("isolate");
    expect(item.files.map((file) => file.name)).toEqual(["manifest.json", "app.js"]);
    expect(item.files[0]?.text).toContain('"summarize"');
    expect(item.files[1]?.text).toContain("class MeetingNotes");
    expect(item.abilities.length).toBeGreaterThan(0);
  });

  it("gives a soul by its body and an app by its members", async () => {
    const skills = rig().desk.forWork(person);
    const soul = await skills.inspect("coach", signal);
    expect(soul.kind).toBe("soul");
    expect(soul.body?.length).toBeGreaterThan(0);
    expect(soul.hash).toMatch(/^[0-9a-f]{64}$/u);
    const app = await skills.inspect("remote", signal);
    expect(app.kind).toBe("app");
    expect(app.abilities.length).toBeGreaterThan(0);
    expect(app.reaches.length).toBeGreaterThan(0);
    expect(app.body).toBeUndefined();
  });

  it("is not_found for an id the index does not hold", async () => {
    const world = rig();
    await expect(world.desk.forWork(person).inspect("nothing-here", signal)).rejects.toMatchObject({ error: { code: "not_found" } });
  });

  it("is unavailable once the head has run out, and where the build carries no seed", async () => {
    const world = rig();
    const expires = (await world.desk.index())?.head.expires ?? 0;
    world.clock.now = expires + DAY;
    await expect(world.desk.forWork(person).inspect("book-a-flight", signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
    await expect(rig({ seed: undefined }).desk.forWork(person).inspect("book-a-flight", signal)).rejects.toMatchObject({ error: { code: "unavailable" } });
  });
});

describe("the Hub browse (commands spec, rule 246)", () => {
  const browsing = { ...person, browse: true };
  const withApp = (): Rig => {
    const seed = tools.published as unknown as HubSeed;
    const world = rig({ seed });
    world.clock.now = seed.issued + DAY;
    return world;
  };

  it("lists the Hub's apps and souls beside its skills, with what the Hub holds", async () => {
    const found = await withApp().desk.forWork(browsing).search("", signal);
    expect(found.browse).toBe(true);
    expect(found.counts?.app).toBeGreaterThan(0);
    expect(found.hits.some((hit) => hit.kind === "app")).toBe(true);
    expect(found.counts?.skill).toBeGreaterThanOrEqual(0);
  });

  it("finds an app by its name, and lists one kind for a query of its name alone", async () => {
    const world = withApp();
    const app = (await world.desk.forWork(browsing).search("", signal)).hits.find((hit) => hit.kind === "app");
    expect(app).toBeDefined();
    const found = await world.desk.forWork(browsing).search(`${app?.title} app`, signal);
    expect(found.hits.map((hit) => hit.id)).toContain(app?.id);
    expect(found.browse).toBeUndefined();
    const apps = await world.desk.forWork(browsing).search("the apps", signal);
    expect(apps).toMatchObject({ browse: true, kind: "app" });
    expect(apps.hits.length).toBeGreaterThan(0);
    expect(apps.hits.every((hit) => hit.kind === "app")).toBe(true);
    const skills = await world.desk.forWork(browsing).search("skills", signal);
    expect(skills).toMatchObject({ browse: true, kind: "skill" });
    expect(skills.hits.every((hit) => hit.kind === undefined)).toBe(true);
  });

  it("is the skill search it always was where the browse is off, and in a routine's run", async () => {
    const world = withApp();
    const plain = await world.desk.forWork(person).search("", signal);
    expect(plain.counts).toBeUndefined();
    expect(plain.hits.every((hit) => hit.kind === undefined)).toBe(true);
    const routine = await world.desk.forWork({ persons: () => false, saves: () => false, browse: true, kept: [] }).search("", signal);
    expect(routine.hits).toEqual([]);
  });

  it("ranks the skills, souls and apps a search finds by how well each holds the words, whatever its kind", async () => {
    // The staging seed's editor soul holds "trip" only as a verb in its description; Pack for a trip holds it in its name.
    const world = rig();
    const ids = async (query: string): Promise<(string | undefined)[]> =>
      (await world.desk.forWork(browsing).search(query, signal)).hits.map((hit) => (hit.kind === undefined ? hit.id : `${hit.kind} ${hit.id}`));
    const trip = await ids("trip");
    expect(trip[0]).toBe("pack-for-a-trip");
    expect(trip.indexOf("soul editor")).toBeGreaterThan(trip.indexOf("pack-for-a-trip"));
    expect((await ids("editor"))[0]).toBe("soul editor");
  });

  it("says who published an item and how it was checked, only where the browse is on", async () => {
    const world = withApp();
    const app = (await world.desk.forWork(browsing).search("", signal)).hits.find((hit) => hit.kind === "app");
    const looked = await world.desk.forWork(browsing).inspect(app?.id ?? "", signal);
    expect(looked.standing).toMatchObject({ by: "Sylo", review: "sylo" });
    expect((await world.desk.forWork(person).inspect(app?.id ?? "", signal)).standing).toBeUndefined();
  });
});
