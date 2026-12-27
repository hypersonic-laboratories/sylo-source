// The person's groups on a phone (./groups.ts), against an honest object: a group made with its invites, an invite shown before joining exactly as rule 41
// says, and hidden from someone who blocked its admin or doesn't have them as a contact; and joining from the list.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { noPhoneCore, phoneCore } from "../device/test-core.ts";
import type { PhoneGroups } from "./groups.ts";
import { GroupServer, groupsOf, Person } from "./test-group.ts";

const b64 = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

describe.skipIf(noPhoneCore)("the person's groups", async () => {
  const core = noPhoneCore ? undefined : await phoneCore();
  if (core === undefined) {
    return;
  }
  const started: PhoneGroups[] = [];
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
    vi.setSystemTime(Date.UTC(2026, 11, 24, 12, 0, 0));
  });
  afterEach(() => {
    for (const groups of started.splice(0)) {
      groups.stop();
    }
    vi.useRealTimers();
  });
  const pass = async (ms = 0): Promise<void> => {
    for (let turn = 0; turn < 60; turn += 1) {
      await vi.advanceTimersByTimeAsync(0);
    }
    if (ms > 0) {
      await vi.advanceTimersByTimeAsync(ms);
      await pass();
    }
  };
  /** Ana's group, made from her list with Ben and Cy invited; Ben and Cy are her contacts, and Cy is Ben's. */
  const made = async () => {
    const [ana, ben, cy] = [new Person(core, "Ana"), new Person(core, "Ben"), new Person(core, "Cy")];
    const server = new GroupServer(core);
    const anas = groupsOf(core, server, ana, [ben, cy]);
    started.push(anas.groups);
    const chat = anas.groups.make("Book club", "Ana", [b64(ben.account), b64(cy.account)]);
    await pass(2000);
    return { ana, ben, cy, server, anas, chat };
  };
  const listOf = async (server: GroupServer, person: Person, contacts: readonly Person[], blocked?: ReadonlySet<string>) => {
    const theirs = groupsOf(core, server, person, contacts, blocked);
    started.push(theirs.groups);
    theirs.groups.start();
    await pass(2000);
    return theirs;
  };

  test("are made with their invites, and an invite shows its name, who invited, the person's contacts in it and how many others", async () => {
    const { ana, ben, cy, server, chat } = await made();
    expect(chat).toBe(server.chat);
    // the make is the first request under its pass, before anything is read
    expect(server.asked.slice(0, 2)).toEqual(["POST pass", "POST log"]);
    expect(server.group?.invited).toHaveLength(2);
    const bens = await listOf(server, ben, [ana, cy]);
    expect(bens.groups.view.invites).toEqual([{ chat, name: "Book club", by: b64(ana.account), contacts: [], others: 0, at: expect.any(Number) }]);
    expect(bens.groups.view.groups).toEqual([]);
  });

  test("an invite is checked once and let go of, and checked again only when its row changes", async () => {
    const { ana, ben, server } = await made();
    const bens = await listOf(server, ben, [ana]);
    expect(bens.groups.view.invites).toHaveLength(1);
    expect(bens.groups.held).toBe(0);
    const reads = server.asked.filter((each) => each === "GET log").length;
    bens.groups.start();
    await pass(2000);
    expect(server.asked.filter((each) => each === "GET log").length).toBe(reads);
    expect(bens.groups.view.invites).toHaveLength(1);
  });

  test("before the account is deleted, a group where the person is the only admin is handed on (rule 47)", async () => {
    const { ana, ben, server, anas, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    bens.groups.join(chat as string, "Ben");
    await pass(3000);
    const handed = anas.groups.handOn();
    await pass(5000);
    expect(await handed).toEqual({ unreached: [] });
    expect(server.group?.members.every((each) => each.admin)).toBe(true);
    // with another admin there is nothing to hand on, and nothing is signed
    const entries = server.log?.n;
    const again = anas.groups.handOn();
    await pass(5000);
    expect(await again).toEqual({ unreached: [] });
    expect(server.log?.n).toBe(entries);
  });

  test("a group that can't be reached is named, and the deletion may go on", async () => {
    const { ana, ben, server, anas, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    bens.groups.join(chat as string, "Ben");
    await pass(3000);
    server.failed.push(...Array.from({ length: 200 }, () => "POST log"));
    const handed = anas.groups.handOn();
    await pass(40_000);
    expect(await handed).toEqual({ unreached: [chat] });
  });

  test("an invite shown is hidden once the person blocks its admin, with no restart", async () => {
    const { ana, ben, server } = await made();
    const blocked = new Set<string>();
    const bens = await listOf(server, ben, [ana], blocked);
    expect(bens.groups.view.invites).toHaveLength(1);
    blocked.add(b64(ana.account));
    await bens.groups.refreshPeople();
    await pass(2000);
    expect(bens.groups.view.invites).toEqual([]);
  });

  test("an invite isn't shown from an admin the person blocked, or who isn't their contact", async () => {
    const { ana, ben, cy, server } = await made();
    const blocked = await listOf(server, ben, [ana], new Set([b64(ana.account)]));
    expect(blocked.groups.view.invites).toEqual([]);
    const stranger = await listOf(server, cy, []);
    expect(stranger.groups.view.invites).toEqual([]);
  });

  test("an invite shown is joined from the list, and the group is the person's", async () => {
    const { ana, ben, server, chat } = await made();
    const bens = await listOf(server, ben, [ana]);
    expect(bens.groups.join(chat as string, "Ben")).toBe(true);
    await pass(3000);
    expect(server.group?.members.map((each) => b64(each.account))).toContain(b64(ben.account));
    // someone who wasn't shown the invite can't join it
    expect(bens.groups.join("g.AAAAAAAAAAAAAAAAAAAAAA", "Ben")).toBe(false);
  });
});
