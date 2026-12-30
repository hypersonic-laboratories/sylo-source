// A browser's chats, from the full devices' side (./talk-wraps.ts; crypto objects spec, change `web-talk`, rules 389 and 391; backend API spec, rules 152 and
// 244; the chats spec, rule 55), against the real crypto core on the phones and the backend's stand-in that checks every head, card and proof (./test-talk.ts):
// the wraps of every record at a pairing, the wraps of a new record for the browsers given chats alone, taking chats back with no device putting one after,
// the turn when a browser leaves by each way it can, a chain behind the newest card fetched before anything is wrapped, and two phones turning at once.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, test } from "vitest";
import { noPhoneCore } from "../device/test-core.ts";
import { devicesRoutes } from "../devices/backend.ts";
import { readRecords, writeRecord } from "../devices/records.ts";
import { browserOf, webOffered } from "../devices/test-web.ts";
import { type BackendTarget, postHead } from "../recovery/backend.ts";
import { TalkKeeper } from "./talk-keeper.ts";
import { lookAndNote, notePast } from "./talk-owed.ts";
import { talkWrapRoutes, writeTalkOff } from "./talk-routes.ts";
import { keepTalkWraps, postTalkWraps, SETTLE_MS, type TalkWrapDevice, type TalkWrapInput, type TalkWrapRoutes, takeChatsBack } from "./talk-wraps.ts";
import { newPhone, type Phone, secondPhone, talkInput } from "./test-talk.ts";

const DAY_MS = 86_400_000;
const SIX = ["connectors", "conversation", "core", "files", "profile", "vault"];
const b64 = encodeBase64url;

/** What the backend holds of the browsers: their registrations, which ones' records say `talk`, and every talk wrap it stored, by device and number. */
class Browsers {
  readonly registered = new Set<string>();
  readonly given = new Set<string>();
  readonly wraps = new Map<string, Map<string, Uint8Array>>();
  readonly log: string[] = [];
  /** Runs before each read of the records that say `talk`, by whoever reads them: what a test holds a device at. */
  beforeGiven: ((who: string) => Promise<void>) | undefined;
  /** Runs before each wrap stored, after its checks: an answer on its way. */
  beforePut: ((who: string, device: string) => Promise<void>) | undefined;

  held(device: string): string[] {
    return [...(this.wraps.get(device)?.keys() ?? [])].sort();
  }

  routes(phone: Phone, who: string): TalkWrapRoutes {
    return {
      chain: async () => [...phone.backend.heads],
      newestCard: async () => phone.backend.served?.card ?? "none",
      talkRecords: async () =>
        phone.backend.live.flatMap((id) => {
          const record = phone.backend.records.get(id);
          return record?.envelope === undefined ? [] : [{ id, version: record.version, envelope: record.envelope }];
        }),
      registered: async () => new Set(this.registered),
      givenChats: async () => {
        await this.beforeGiven?.(who);
        return new Set(this.given);
      },
      put: async (wrap) => {
        const device = b64(wrap.device);
        // rule 244: a target the newest head doesn't list as a web entry, or retired, is unknown_device
        const listed = listedWeb(phone).includes(device);
        if (!listed || !this.registered.has(device)) {
          return { ok: false, code: "unknown_device" };
        }
        await this.beforePut?.(who, device);
        const held = this.wraps.get(device) ?? new Map<string, Uint8Array>();
        held.set(`${wrap.rotations}.${wrap.n}`, wrap.envelope);
        this.wraps.set(device, held);
        this.log.push(`${who} put ${device} ${wrap.rotations}.${wrap.n}`);
        return { ok: true, value: {} };
      },
      remove: async (device) => {
        this.wraps.delete(b64(device));
        this.log.push(`${who} delete ${b64(device)}`);
        return { ok: true, value: {} };
      },
    };
  }
}

/** The web entries the backend's newest head lists, by id. */
function listedWeb(phone: Phone): string[] {
  const opened = SyloCryptoChecker.core?.decodeObject("bundle", phone.backend.heads.at(-1) ?? new Uint8Array());
  const devices = opened?.ok === true && Array.isArray(opened.object.devices) ? opened.object.devices : [];
  return devices.flatMap((entry) => {
    const map = entry as { readonly web?: unknown; readonly id?: unknown };
    return map.web === true && map.id instanceof Uint8Array ? [b64(map.id)] : [];
  });
}

const SyloCryptoChecker: { core?: SyloCrypto } = {};

function wrapDevice(phone: Phone): TalkWrapDevice {
  const device = phone.device.talkWrapDevice();
  if (device === undefined) {
    throw new Error("this phone wraps nothing");
  }
  return device;
}

function wrapInput(phone: Phone, browsers: Browsers, who = "a"): TalkWrapInput {
  return {
    store: phone.store,
    device: wrapDevice(phone),
    routes: browsers.routes(phone, who),
    now: () => Date.now() + phone.clock.skew,
    dropLapsed: () => phone.device.dropLapsedAt(phone.target),
  };
}

/** The phone's look with wraps, as its talk keeper runs it (core/device/this-device.ts). */
function kept(phone: Phone, browsers: Browsers, who = "a") {
  return keepTalkWraps({ ...wrapInput(phone, browsers, who), look: () => lookAndNote(phone.store, talkInput(phone)) });
}

/** A computer approved as a web device on `phone`: its head stored and taken, and registered. */
async function addBrowser(
  phone: Phone,
  browsers: Browsers,
  options: { readonly talk?: boolean } = {},
): Promise<{ readonly id: string; readonly bytes: Uint8Array }> {
  const browser = SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
  const now = Date.now() + phone.clock.skew;
  const exp = now + 90_000;
  const made = browserOf(browser, exp);
  const approver = phone.device.approver();
  const joined = approver.join({ kind: "device", initiator: "joiner", exp, pairing: made.id, secret: made.secret });
  joined.pairing.finish({ peer: made.share, now });
  made.pairing.finish({ peer: joined.share, now });
  const offer = await webOffered(made.pairing, { label: "Chrome on MacBook Pro", scopes: SIX, now, be: false, bs: false });
  const opened = approver.openOffer(joined.pairing, offer.box);
  if (!opened.ok || opened.device === null) {
    throw new Error(opened.ok ? "no device" : opened.code);
  }
  const check = approver.check("Confirm it's you");
  const approved = await approver.approveWebDevice(joined.pairing, opened.device, check);
  check.end();
  if (!approved.ok) {
    throw new Error(approved.code);
  }
  expect(await postHead(phone.target, approved.head)).toBe("stored");
  expect(await phone.device.adoptChain([...phone.backend.heads])).toBe(true);
  joined.pairing.drop();
  const id = b64(approved.device);
  browsers.registered.add(id);
  if (options.talk !== false) {
    browsers.given.add(id);
  }
  return { id, bytes: approved.device };
}

/** Removes the web device `id` from `phone`'s account in a head of the phone's own, as Devices does, and nothing more: no turn, no wrap. */
async function removeBrowser(phone: Phone, id: Uint8Array): Promise<void> {
  const signed = await phone.device.devices().signRemoval(id, "Remove");
  if (!signed.ok) {
    throw new Error(signed.code);
  }
  expect(await postHead(phone.target, signed.head)).toBe("stored");
  expect(await phone.device.adoptChain([...phone.backend.heads])).toBe(true);
}

/** A phone ready with its first talk card, the checker's core at hand. */
async function ready(): Promise<Phone> {
  const phone = await newPhone();
  SyloCryptoChecker.core ??= SyloCrypto.instantiate(await loadModule(), { environment: "staging" });
  const look = await lookAndNote(phone.store, talkInput(phone));
  expect(look.state).toBe("ready");
  return phone;
}

/** The number of the card the backend serves. */
function servedN(phone: Phone): number {
  return phone.backend.served?.n ?? 0;
}

/** Makes the account's next card, as a line started over would. */
async function nextCard(phone: Phone): Promise<void> {
  const before = servedN(phone);
  const served = phone.backend.served;
  if (served === undefined) {
    throw new Error("no card");
  }
  await notePast(phone.store, b64(phone.device.account()), { rotations: served.rotations, n: served.n });
  expect((await lookAndNote(phone.store, talkInput(phone))).state).toBe("ready");
  expect(servedN(phone)).toBe(before + 1);
}

describe.skipIf(noPhoneCore)("the wraps a browser given chats is posted", () => {
  test("at its pairing: one of every talk record the account holds, oldest first", async () => {
    const phone = await ready();
    await nextCard(phone);
    await nextCard(phone);
    const browsers = new Browsers();
    const browser = await addBrowser(phone, browsers);
    const posted = await postTalkWraps(wrapInput(phone, browsers), { to: browser.bytes, records: "all" });
    expect(posted).toEqual({ ok: true, count: 3 });
    expect(browsers.held(browser.id)).toEqual(["0.1", "0.2", "0.3"]);
    // each is an envelope as the core seals one (rule 389), at most 1024 bytes
    for (const envelope of browsers.wraps.get(browser.id)?.values() ?? []) {
      expect(envelope.length).toBeLessThanOrEqual(1024);
      expect(SyloCryptoChecker.core?.decodeObject("envelope", envelope).ok).toBe(true);
    }
  });

  test("none to a browser the person didn't give chats, nor to one signed out", async () => {
    const phone = await ready();
    const browsers = new Browsers();
    const without = await addBrowser(phone, browsers, { talk: false });
    const retired = await addBrowser(phone, browsers);
    browsers.registered.delete(retired.id);
    expect(await postTalkWraps(wrapInput(phone, browsers), { records: "all" })).toEqual({ ok: true, count: 0 });
    expect(browsers.wraps.size).toBe(0);
    expect(without.id).not.toBe(retired.id);
  });

  test("a new record's wrap goes only to the browsers whose record says talk", async () => {
    const phone = await ready();
    const browsers = new Browsers();
    const given = await addBrowser(phone, browsers);
    const not = await addBrowser(phone, browsers, { talk: false });
    await kept(phone, browsers);
    expect(browsers.held(given.id)).toEqual(["0.1"]);
    await nextCard(phone);
    const look = await kept(phone, browsers);
    expect(look.look.state).toBe("ready");
    expect(look.problem).toBeUndefined();
    expect(browsers.held(given.id)).toEqual(["0.1", "0.2"]);
    expect(browsers.held(not.id)).toEqual([]);
    // the catch-up after each look puts nothing twice
    await kept(phone, browsers);
    expect(browsers.log.filter((each) => each.includes(given.id))).toHaveLength(2);
  });

  test("a browser this phone never wrapped for is given every record at its next look: a pairing whose wraps didn't all go loses no history", async () => {
    const phone = await ready();
    await nextCard(phone);
    await nextCard(phone);
    const browsers = new Browsers();
    // approved and given chats, its wraps never posted (it registered late, or its record wasn't written yet)
    const late = await addBrowser(phone, browsers);
    const look = await kept(phone, browsers);
    expect(look.problem).toBeUndefined();
    expect(browsers.held(late.id)).toEqual(["0.1", "0.2", "0.3"]);
    await kept(phone, browsers);
    expect(browsers.log.filter((each) => each.includes(late.id))).toHaveLength(3);
  });
});

describe.skipIf(noPhoneCore)("the turn when a browser leaves", () => {
  test("removed: by a head another build signed, the next look turns the card and wraps it for the browser that stays", async () => {
    const phone = await ready();
    const browsers = new Browsers();
    const leaving = await addBrowser(phone, browsers);
    const staying = await addBrowser(phone, browsers);
    await kept(phone, browsers);
    expect(servedN(phone)).toBe(1);
    // the removal made by itself, as a build before this change does: no card
    await removeBrowser(phone, leaving.bytes);
    expect(servedN(phone)).toBe(1);
    const look = await kept(phone, browsers);
    expect(look.look.state).toBe("ready");
    expect(servedN(phone)).toBe(2);
    expect(browsers.held(staying.id)).toEqual(["0.1", "0.2"]);
    expect(browsers.held(leaving.id)).toEqual(["0.1"]);
    // turned once: the new card was made on a chain that doesn't list the browser that left
    await kept(phone, browsers);
    expect(servedN(phone)).toBe(2);
  });

  test("past its 30 days: dropped in a head of the phone's own, then the card turns", async () => {
    const phone = await ready();
    const browsers = new Browsers();
    await addBrowser(phone, browsers);
    await kept(phone, browsers);
    expect(servedN(phone)).toBe(1);
    phone.clock.skew = 31 * DAY_MS;
    const look = await kept(phone, browsers);
    expect(look.look.state).toBe("ready");
    expect(listedWeb(phone)).toEqual([]);
    expect(servedN(phone)).toBe(2);
  });

  test("signed out: once its registration is gone past the settling time, the card turns once, though the chain still lists it", async () => {
    const phone = await ready();
    const browsers = new Browsers();
    const out = await addBrowser(phone, browsers);
    await kept(phone, browsers);
    browsers.registered.delete(out.id);
    // not yet: a browser just approved may not have registered
    await kept(phone, browsers);
    expect(servedN(phone)).toBe(1);
    phone.clock.skew = SETTLE_MS + 60_000;
    await kept(phone, browsers);
    expect(servedN(phone)).toBe(2);
    expect(listedWeb(phone)).toEqual([out.id]);
    await kept(phone, browsers);
    expect(servedN(phone)).toBe(2);
  });

  test("signed out without ever being given chats: no turn, as it held no talk secret", async () => {
    const phone = await ready();
    const browsers = new Browsers();
    const out = await addBrowser(phone, browsers, { talk: false });
    await kept(phone, browsers);
    browsers.registered.delete(out.id);
    phone.clock.skew = SETTLE_MS + 60_000;
    await kept(phone, browsers);
    expect(servedN(phone)).toBe(1);
  });

  test("two phones turning at once make one card between them, and each ends on it", async () => {
    const one = await ready();
    const browsers = new Browsers();
    const leaving = await addBrowser(one, browsers);
    await kept(one, browsers);
    const two = await secondPhone(one);
    await removeBrowser(one, leaving.bytes);
    expect(await two.device.adoptChain([...one.backend.heads])).toBe(true);
    one.backend.log.splice(0);
    const [first, second] = await Promise.all([kept(one, browsers, "one"), kept(two, browsers, "two")]);
    // both made a card of the next number, and the backend took one of them
    expect(one.backend.log.filter((each) => each === "PUT /v1/people/talk-card")).toHaveLength(2);
    expect(first.look.state).toBe("ready");
    expect(second.look.state).toBe("ready");
    expect(servedN(one)).toBe(2);
    expect(one.backend.talk).toHaveLength(2);
    // whoever lost asked the core again, and nothing more is owed on either phone
    expect(wrapDevice(one).turnOwed(one.backend.served?.card ?? new Uint8Array())).toEqual({ ok: true, owed: false });
    expect(wrapDevice(two).turnOwed(one.backend.served?.card ?? new Uint8Array())).toEqual({ ok: true, owed: false });
  });

  test("a card whose head reads as none (a core before version 7) is turned by the core's word alone, never by a head read here", async () => {
    const asked: Uint8Array[] = [];
    const notes = new Map<string, string>();
    const store = {
      get: async (key: string) => notes.get(key),
      set: async (key: string, value: string) => void notes.set(key, value),
      delete: async (key: string) => void notes.delete(key),
    };
    let n = 1;
    const device: TalkWrapDevice = {
      account: () => new Uint8Array(32).fill(1),
      webEntries: () => [],
      adoptChain: async () => true,
      cardNumber: () => ({ ok: true, rotations: 0, n }),
      recordNumber: () => ({ rotations: 0, n }),
      wrap: () => ({ ok: false, code: "unused" }),
      // a card of no head is head 0: owed while a browser ever left, which only the core reads
      turnOwed: (card) => {
        asked.push(card);
        return { ok: true, owed: card[0] === 1 };
      },
      requestProof: () => new Uint8Array(),
    };
    const routes = new Browsers();
    const looked = await keepTalkWraps({
      store,
      device,
      routes: { ...routes.routes({} as Phone, "x"), newestCard: async () => "none" },
      now: Date.now,
      look: async () => {
        const card = Uint8Array.of(n);
        const number = { rotations: 0, n };
        if (n === 1) {
          n = 2;
        }
        return { state: "ready", number, card, record: { id: "r", version: 1, envelope: new Uint8Array() } };
      },
    });
    expect(looked.look.state).toBe("ready");
    expect(asked.map((card) => card[0])).toEqual([1, 2]);
    expect(notes.get(`sylo.people.talk-owed.${b64(device.account())}`)).toContain('"past":{"rotations":0,"n":1}');
  });
});

describe.skipIf(noPhoneCore)("a chain behind the newest card", () => {
  /** A phone whose browser left by another phone's head, and two more phones of the account whose chains stop before that head. */
  async function behind() {
    const one = await ready();
    const browsers = new Browsers();
    const leaving = await addBrowser(one, browsers);
    const staying = await addBrowser(one, browsers);
    await kept(one, browsers);
    const [two, three] = [await secondPhone(one), await secondPhone(one)];
    // the third phone wrapped the first card for both browsers itself, so its catch-up is of the newest record alone
    const note = `sylo.people.talk-wrapped.${b64(one.device.account())}`;
    await three.store.set(note, (await one.store.get(note)) ?? "{}");
    await removeBrowser(one, leaving.bytes);
    // still registered, so only the chain keeps it out
    const turned = await kept(one, browsers, "one");
    expect(turned.look.state).toBe("ready");
    expect(servedN(one)).toBe(2);
    browsers.wraps.clear();
    for (const phone of [two, three]) {
      expect(
        wrapDevice(phone)
          .webEntries()
          .map((entry) => b64(entry.id)),
      ).toContain(leaving.id);
    }
    return { browsers, leaving, staying, two, three };
  }

  test("the core wraps nothing while the newest card was made on a newer chain (stale_bundle): the chain is fetched, and the browser it dropped gets nothing", async () => {
    const { browsers, leaving, staying, two } = await behind();
    // every record, as at a pairing: the old one opens on the old chain, and the core still refuses to wrap it under the newer card
    const posted = await postTalkWraps(wrapInput(two, browsers, "two"), { records: "all" });
    expect(posted).toEqual({ ok: true, count: 2 });
    expect(browsers.held(staying.id)).toEqual(["0.1", "0.2"]);
    expect(browsers.held(leaving.id)).toEqual([]);
    expect(
      wrapDevice(two)
        .webEntries()
        .map((entry) => b64(entry.id)),
    ).not.toContain(leaving.id);
  });

  test("the newest card's record that doesn't open on the old chain has it fetched too", async () => {
    const { browsers, leaving, staying, three } = await behind();
    const posted = await postTalkWraps(wrapInput(three, browsers, "three"), { records: "newest" });
    expect(posted).toEqual({ ok: true, count: 1 });
    expect(browsers.held(staying.id)).toEqual(["0.2"]);
    expect(browsers.held(leaving.id)).toEqual([]);
  });

  test("a chain that stays behind is tried a bounded number of times", async () => {
    const { browsers, two } = await behind();
    const routes = browsers.routes(two, "two");
    let fetched = 0;
    const stuck: TalkWrapRoutes = {
      ...routes,
      // a backend that keeps serving the chain from before the head that dropped the browser
      chain: async () => {
        fetched += 1;
        return [...two.device.devices().heads()];
      },
    };
    const posted = await postTalkWraps({ ...wrapInput(two, browsers, "two"), routes: stuck }, { records: "all" });
    expect(posted).toEqual({ ok: false, code: "stale_bundle" });
    expect(fetched).toBe(3);
    expect(browsers.log.filter((each) => each.startsWith("two put"))).toEqual([]);
  });
});

describe.skipIf(noPhoneCore)("taking a browser's chats back", () => {
  test("says no in its record, deletes its wraps and turns the card, which only the browsers still given chats are wrapped", async () => {
    const phone = await ready();
    const browsers = new Browsers();
    const taken = await addBrowser(phone, browsers);
    const other = await addBrowser(phone, browsers);
    await kept(phone, browsers);
    expect(browsers.held(taken.id)).toEqual(["0.1"]);
    const done = await takeChatsBack({
      ...wrapInput(phone, browsers),
      browser: taken.bytes,
      writeOff: async () => {
        browsers.given.delete(taken.id);
        return { ok: true };
      },
      look: () => kept(phone, browsers),
    });
    expect(done).toEqual({ ok: true });
    expect(servedN(phone)).toBe(2);
    expect(browsers.held(taken.id)).toEqual([]);
    expect(browsers.held(other.id)).toEqual(["0.1", "0.2"]);
    // it stays listed and registered: taking chats back isn't removing it
    expect(listedWeb(phone)).toContain(taken.id);
  });

  test("a stop after the first step still turns the card at the next look", async () => {
    const phone = await ready();
    const browsers = new Browsers();
    const taken = await addBrowser(phone, browsers);
    await kept(phone, browsers);
    const stopped = await takeChatsBack({
      ...wrapInput(phone, browsers),
      browser: taken.bytes,
      writeOff: async () => {
        throw new Error("this run of the app ended here");
      },
      look: () => kept(phone, browsers),
    }).catch(() => "stopped");
    expect(stopped).toBe("stopped");
    expect(servedN(phone)).toBe(1);
    await kept(phone, browsers);
    expect(servedN(phone)).toBe(2);
  });

  test("another phone that read the browser's record before it said no puts nothing after", async () => {
    const one = await ready();
    const browsers = new Browsers();
    const taken = await addBrowser(one, browsers);
    await kept(one, browsers);
    browsers.wraps.clear();
    const two = await secondPhone(one);
    // the second phone's catch-up reads that the browser has chats, and is held there before its first wrap, while the first phone takes them back
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reads = 0;
    browsers.beforeGiven = async (who) => {
      if (who === "two") {
        reads += 1;
        if (reads === 2) {
          await held;
        }
      }
    };
    const catchUp = postTalkWraps(wrapInput(two, browsers, "two"), { records: "all" });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const done = await takeChatsBack({
      ...wrapInput(one, browsers, "one"),
      browser: taken.bytes,
      writeOff: async () => {
        browsers.given.delete(taken.id);
        return { ok: true };
      },
      look: () => kept(one, browsers, "one"),
    });
    expect(done).toEqual({ ok: true });
    release();
    expect(await catchUp).toEqual({ ok: true, count: 0 });
    expect(browsers.held(taken.id)).toEqual([]);
    expect(browsers.log.filter((each) => each.startsWith("two put"))).toEqual([]);
  });

  test("a wrap already on its way when the record said no is deleted by the second delete", async () => {
    const one = await ready();
    const browsers = new Browsers();
    const taken = await addBrowser(one, browsers);
    await kept(one, browsers);
    browsers.wraps.clear();
    const two = await secondPhone(one);
    let land: () => void = () => undefined;
    const landing = new Promise<void>((resolve) => {
      land = resolve;
    });
    let landed: () => void = () => undefined;
    const isLanded = new Promise<void>((resolve) => {
      landed = resolve;
    });
    browsers.beforePut = async (who) => {
      if (who === "two") {
        await landing;
      }
    };
    const catchUp = postTalkWraps(wrapInput(two, browsers, "two"), { to: taken.bytes, records: "all" }).then((posted) => {
      landed();
      return posted;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    let deletes = 0;
    const routes = browsers.routes(one, "one");
    const done = await takeChatsBack({
      ...wrapInput(one, browsers, "one"),
      routes: {
        ...routes,
        remove: async (device) => {
          deletes += 1;
          if (deletes === 2) {
            // the second phone's wrap lands between the turn and the second delete
            land();
            await isLanded;
          }
          return routes.remove(device);
        },
      },
      browser: taken.bytes,
      writeOff: async () => {
        browsers.given.delete(taken.id);
        return { ok: true };
      },
      look: () => kept(one, browsers, "one"),
    });
    expect(done).toEqual({ ok: true });
    expect((await catchUp).ok).toBe(true);
    expect(browsers.log.some((each) => each.startsWith("two put"))).toBe(true);
    // what landed was the old record's, whose secret the browser held already, and it is gone again
    expect(browsers.log.filter((each) => each.startsWith("two put")).every((each) => each.endsWith(" 0.1"))).toBe(true);
    expect(browsers.held(taken.id)).toEqual([]);
  });
});

describe.skipIf(noPhoneCore)("taking chats back while the card moves", () => {
  /** A phone with one browser given chats and wrapped the first card, and the browsers' backend. */
  async function given() {
    const phone = await ready();
    const browsers = new Browsers();
    const taken = await addBrowser(phone, browsers);
    await kept(phone, browsers);
    expect(browsers.held(taken.id)).toEqual(["0.1"]);
    return { phone, browsers, taken };
  }

  const writeOff = (browsers: Browsers, id: string) => async () => {
    browsers.given.delete(id);
    return { ok: true as const };
  };

  test.each(["lookNow", "lookAfter"] as const)(
    "through the real keeper (%s): a look already under way, which read what the phone kept before the take-back, isn't taken for the turn",
    async (call) => {
      const { phone, browsers, taken } = await given();
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const hold = new Set<"on">();
      const keeper = new TalkKeeper<Phone>({
        look: async (device) => {
          const looked = await kept(device, browsers);
          if (hold.has("on")) {
            hold.delete("on");
            await held;
          }
          return looked.look;
        },
        keepsLooking: () => true,
      });
      // the Devices page set a look going as it read the device; it read the note before the take-back wrote it, and comes back with the first card
      hold.add("on");
      const running = keeper.lookNow(phone, phone.target);
      for (let turn = 0; turn < 200 && hold.has("on"); turn += 1) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      expect(hold.has("on")).toBe(false);
      const done = await takeChatsBack({
        ...wrapInput(phone, browsers),
        browser: taken.bytes,
        writeOff: writeOff(browsers, taken.id),
        // asked while that look is still under way, which it lets go of only then
        look: () => {
          const asked = keeper[call](phone, phone.target);
          release();
          return asked;
        },
      });
      expect((await running)?.state).toBe("ready");
      expect(done).toEqual({ ok: true });
      expect(servedN(phone)).toBe(2);
      expect(browsers.held(taken.id)).toEqual([]);
    },
  );

  test("another phone that makes the next card while it still sees the browser given chats: the turn goes past that card, whose wrap lands late", async () => {
    const { phone: one, browsers, taken } = await given();
    const two = await secondPhone(one);
    // the second phone wrapped the first card itself, so it goes on with the newest record alone
    const note = `sylo.people.talk-wrapped.${b64(one.device.account())}`;
    await two.store.set(note, (await one.store.get(note)) ?? "{}");
    let reached: () => void = () => undefined;
    const atPut = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let land: () => void = () => undefined;
    const landing = new Promise<void>((resolve) => {
      land = resolve;
    });
    browsers.beforePut = async (who) => {
      if (who === "two") {
        reached();
        await landing;
      }
    };
    let twoDone: Promise<unknown> = Promise.resolve();
    let deletes = 0;
    const routes = browsers.routes(one, "one");
    const done = await takeChatsBack({
      ...wrapInput(one, browsers, "one"),
      routes: {
        ...routes,
        remove: async (device) => {
          const removed = await routes.remove(device);
          deletes += 1;
          if (deletes === 2) {
            // the second phone's wrap of its card lands after the second delete
            land();
            await twoDone;
          }
          return removed;
        },
      },
      browser: taken.bytes,
      writeOff: async () => {
        // before the record says no: the second phone makes card 2 and goes to wrap it for the browser, which it still reads as given chats
        await notePast(two.store, b64(two.device.account()), { rotations: 0, n: 1 });
        twoDone = kept(two, browsers, "two");
        await atPut;
        return writeOff(browsers, taken.id)();
      },
      look: () => kept(one, browsers, "one"),
    });
    await twoDone;
    expect(done).toEqual({ ok: true });
    // the browser holds card 2's secret, by the wrap that landed late, and the card that stands is 3
    expect(browsers.held(taken.id)).toEqual(["0.2"]);
    expect(servedN(one)).toBe(3);
  });

  test("a look that never comes past the noted card says so, after a bounded number of looks", async () => {
    const { phone, browsers, taken } = await given();
    let looks = 0;
    const done = await takeChatsBack({
      ...wrapInput(phone, browsers),
      browser: taken.bytes,
      writeOff: writeOff(browsers, taken.id),
      // a look that keeps answering with the card from before
      look: async () => {
        looks += 1;
        return { state: "ready" as const, number: { rotations: 0, n: 1 }, card: new Uint8Array(), record: { id: "r", version: 1, envelope: new Uint8Array() } };
      },
    });
    expect(done).toEqual({ ok: false, code: "not_turned" });
    expect(looks).toBe(3);
  });
});

/** The backend's web registrations, `core` records and talk-wrap routes in front of the stand-in, for the real routes (./talk-routes.ts). */
class RealBackend {
  readonly #core = new Map<string, { version: number; envelope: string | undefined }>();
  readonly #phone: Phone;
  readonly #browsers: Browsers;

  constructor(phone: Phone, browsers: Browsers) {
    this.#phone = phone;
    this.#browsers = browsers;
  }

  get target(): BackendTarget {
    return { origin: this.#phone.target.origin, backendToken: this.#phone.target.backendToken, fetch: (url, init) => this.#fetch(url, init) };
  }

  async #fetch(url: string, init: RequestInit): Promise<Response> {
    const forward = this.#phone.target.fetch ?? fetch;
    const what = `${init.method ?? "GET"} ${new URL(url).pathname}`;
    const body = typeof init.body === "string" ? init.body : "";
    if (what === "GET /v1/devices") {
      const listed = (await (await forward(url, init)).json()) as { devices: object[] };
      const web = [...this.#browsers.registered].map((id) => ({ device: id, platform: "web", at: Date.now(), listed: true }));
      return Response.json({ devices: [...listed.devices, ...web], logins: [] });
    }
    if (what === "GET /v1/records/core/device") {
      const live = [...this.#core].filter(([, record]) => record.envelope !== undefined);
      return Response.json({
        records: live.map(([id, record]) => ({ scope: "core", kind: "device", id, version: record.version, at: Date.now(), envelope: record.envelope })),
      });
    }
    const changes = what === "POST /v1/changesets" ? (JSON.parse(body) as { changes: Change[] }).changes : [];
    if (changes.length > 0 && changes.every((change) => change.scope === "core")) {
      return this.#changes(changes);
    }
    if (!what.includes(" /v1/talk-wraps/")) {
      return forward(url, init);
    }
    // PUT /v1/talk-wraps/{device}/{rotations}/{n}, DELETE /v1/talk-wraps/{device}
    const [, , , device = "", rotations, n] = new URL(url).pathname.split("/");
    return this.#wrap(init.method === "DELETE", device, `${rotations}.${n}`, body);
  }

  #changes(changes: readonly Change[]): Response {
    const versionOf = (id: string): number => this.#core.get(id)?.version ?? 0;
    const conflicts = changes.flatMap((change, index) => (change.version === versionOf(change.id) + 1 ? [] : [{ index, version: versionOf(change.id) }]));
    if (conflicts.length > 0) {
      return Response.json({ error: "version_conflict", conflicts }, { status: 409 });
    }
    for (const change of changes) {
      this.#core.set(change.id, { version: change.version, envelope: change.op === "put" ? change.envelope : undefined });
    }
    return Response.json({ cursor: 1, at: Date.now() });
  }

  #wrap(isDelete: boolean, device: string, number: string, body: string): Response {
    const browsers = this.#browsers;
    if (isDelete) {
      browsers.wraps.delete(device);
      browsers.log.push(`real delete ${device}`);
      return Response.json({});
    }
    if (!listedWeb(this.#phone).includes(device) || !browsers.registered.has(device)) {
      return Response.json({ error: "unknown_device" }, { status: 404 });
    }
    const envelope = decodeBase64url(String((JSON.parse(body) as { envelope: string }).envelope)) ?? new Uint8Array();
    const held = browsers.wraps.get(device) ?? new Map<string, Uint8Array>();
    held.set(number, envelope);
    browsers.wraps.set(device, held);
    browsers.log.push(`real put ${device} ${number}`);
    return Response.json({});
  }
}

interface Change {
  readonly scope: string;
  readonly op: string;
  readonly id: string;
  readonly version: number;
  readonly envelope?: string;
}

describe.skipIf(noPhoneCore)("through the real routes (./talk-routes.ts)", () => {
  test("the sealed records that say talk and the registrations decide who is wrapped, and taking chats back writes the record no and deletes its wraps", async () => {
    const phone = await ready();
    const browsers = new Browsers();
    const [given, not, retired] = [await addBrowser(phone, browsers), await addBrowser(phone, browsers), await addBrowser(phone, browsers)];
    const { target } = new RealBackend(phone, browsers);
    const routes = devicesRoutes({ ...target, edgeOrigin: "" });
    for (const [browser, talk] of [
      [given, true],
      [not, false],
      [retired, true],
    ] as const) {
      const written = await writeRecord(
        phone.device.devices(),
        routes,
        { kind: "device", id: browser.id, version: 0 },
        { label: "Chrome on MacBook Pro", talk },
      );
      expect(written.ok).toBe(true);
    }
    // the stand-in's set is not what decides here: the records are
    browsers.given.clear();
    browsers.registered.delete(retired.id);
    const device = wrapDevice(phone);
    const input: TalkWrapInput = { store: phone.store, device, routes: talkWrapRoutes(target, phone.device, device), now: Date.now };
    const look = () => keepTalkWraps({ ...input, look: () => lookAndNote(phone.store, talkInput(phone)) });
    expect((await look()).problem).toBeUndefined();
    expect(browsers.held(given.id)).toEqual(["0.1"]);
    expect(browsers.held(not.id)).toEqual([]);
    expect(browsers.held(retired.id)).toEqual([]);
    const done = await takeChatsBack({ ...input, browser: given.bytes, writeOff: () => writeTalkOff(target, phone.device, given.bytes), look });
    expect(done).toEqual({ ok: true });
    expect(servedN(phone)).toBe(2);
    expect(browsers.held(given.id)).toEqual([]);
    expect(browsers.log.filter((each) => each === `real delete ${given.id}`)).toHaveLength(2);
    const kept_ = await readRecords(phone.device.devices(), routes, "device");
    expect(kept_.ok && kept_.value.find((record) => record.id === given.id)?.names).toEqual({ label: "Chrome on MacBook Pro", talk: false });
  });
});
