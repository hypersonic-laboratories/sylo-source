// The pod answers a sign-in request from the copies of "On its own" logins (client protocol rule 1093; crypto objects spec, rules 299 to 301), with the real crypto core and the
// object's own table: it fills while no device answers, under a held `logins`; it answers nothing in the default mode, after a drop, with no copy for the site, past its caps or on a
// host the person never fills; the first answer wins; and nothing it writes holds a password, a username or an address.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import cryptoModule from "@sylo/crypto/sylo_crypto.wasm";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type { BoxFillOffer } from "@sylo/protocol/box/ops";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeServerFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { describe, expect, it, vi } from "vitest";
import { type LogEvent, type LogFields, logLine } from "../log.ts";
import { PodLogins } from "../pod-logins.ts";
import { syloStub } from "../sylo.ts";
import { SyloKeys } from "../sylo-keys.ts";
import type { TestPerson } from "../test-backend.ts";
import { FIXTURE_PASSWORD, FIXTURE_USERNAME, fillKeyFor, type PodCopy, podCopy, podPerson } from "../test-pod.ts";
import {
  POD_ANSWERS_PER_RUN,
  POD_LOGINS_PER_RUN,
  POD_MAKES_PER_DAY,
  POD_MAKES_PER_RUN,
  POD_SETTLE_MS,
  POD_WAIT_MS,
  PodFill,
  type PodFillParts,
  type PodMade,
  waitWhile,
} from "./pod-fill.ts";

const HOUR = 3_600_000;
const FRAME = "https://login.example.com";
const TOP = "https://www.example.com";

interface Rig {
  readonly person: TestPerson;
  readonly keys: SyloKeys;
  readonly store: PodLogins;
  readonly pod: PodFill;
  readonly lines: string[];
  readonly state: {
    on: boolean;
    deviceOnline: boolean;
    deviceAnswers: boolean;
    day: "ok" | "day";
    waited: number[];
    spent: number;
    vetoed: boolean;
    /** Counts the makes asked of the core, and what a make is told it was for. */
    made: number;
    /** How often the pod told the request a login was made for it. */
    told: number;
    /** The confirmations the pod asked of the person's devices for a make, and how it ended the requests the person did not confirm. */
    grants: { runId: string; site: string; username?: string }[];
    ended: string[];
    /** How the card of a make ends; set to a promise to hold it open, as a person's answer comes later. Resolves `done` at once by default. */
    grantEnd?: Promise<"done" | "declined" | "expired" | "closed" | "failed" | "unconfirmable"> | undefined;
    /** Runs while the pod waits for a device, as a device frame would arrive then. */
    duringWait?: (() => void | Promise<void>) | undefined;
    /** Runs while the pod counts its answer, as a device frame would arrive then. */
    duringSpend?: (() => void) | undefined;
  };
  put(copy: PodCopy): "kept" | "stale_item" | "too_many";
  ask(options?: {
    readonly fresh?: boolean;
    readonly account?: string;
    readonly origin?: string;
    readonly top?: string;
    readonly run?: string;
    readonly open?: () => boolean;
    readonly vetoed?: () => boolean;
  }): Promise<{
    readonly sealed: string | undefined;
    readonly box: ReturnType<typeof fillKeyFor>;
    readonly offer: BoxFillOffer;
  }>;
}

/** A pod in a fresh object: the person's session, and `logins` under a sub-intent when `logins` says so, standing in for a task's release. */
async function withPod(run: (rig: Rig) => Promise<void>, logins = true): Promise<void> {
  const person = podPerson();
  const stub = syloStub(env, `${encodeBase64url(crypto.getRandomValues(new Uint8Array(32)))}.main`);
  await runInDurableObject(stub, async (_instance, state) => {
    const keys = new SyloKeys(cryptoModule, "local", person.account, state.storage);
    const take = async (frame: ReturnType<typeof person.session>) => {
      const opened = await keys.openSession(
        decodeBase64url(frame.intent) ?? new Uint8Array(),
        decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
        async () => person.heads,
      );
      expect(opened.ok).toBe(true);
    };
    await take(person.session(keys.activationKey));
    if (logins) {
      await take(person.session(keys.activationKey, { kind: "sub", scopes: [person.current("logins")] }));
    }
    const store = new PodLogins(state.storage.sql);
    const lines: string[] = [];
    const flags: Rig["state"] = {
      on: true,
      deviceOnline: false,
      deviceAnswers: false,
      day: "ok",
      waited: [],
      spent: 0,
      vetoed: false,
      made: 0,
      told: 0,
      grants: [],
      ended: [],
    };
    const parts: PodFillParts = {
      on: () => flags.on,
      logins: store,
      seal: (input, as) => keys.sealPodFill(input, as),
      make: (input, as) => {
        flags.made += 1;
        const made = keys.makePodLogin(input, as);
        return made.ok ? { ...made, epoch: person.current("logins").epoch } : made;
      },
      registrableDomain: (host) => keys.registrableDomain(host),
      sameSite: (origin, top) => keys.sameLoginSite(origin, top),
      holder: () => ({ release: null }),
      deviceOnline: () => flags.deviceOnline,
      holds: (as) => keys.liveFor("logins", as) !== undefined,
      grant: {
        ask: (input) => {
          flags.grants.push(input);
          return flags.grantEnd ?? Promise.resolve("done");
        },
      },
      spend: async () => {
        flags.spent += 1;
        flags.duringSpend?.();
        return flags.day;
      },
      now: () => Date.now(),
      // A device that answers during the wait leaves the request not open: the wait ends false. Else the wait is the request's state when it ends, as the real one is.
      wait: async (ms, open) => {
        flags.waited.push(ms);
        await flags.duringWait?.();
        // the wait on a make's card lasts until the card or the request ends, as the real one's ticks do
        while (ms !== POD_WAIT_MS && ms !== POD_SETTLE_MS && !flags.deviceAnswers && open()) {
          await new Promise((resolve) => setTimeout(resolve, 1));
        }
        return !flags.deviceAnswers && open();
      },
      log: (event: LogEvent, fields: LogFields) => void lines.push(logLine(event, fields)),
    };
    const pod = new PodFill(parts);
    const rig: Rig = {
      person,
      keys,
      store,
      pod,
      lines,
      state: flags,
      put: (copy) => store.put(copy.put),
      ask: async (options = {}) => {
        const box = fillKeyFor(person, options.run ?? "run-1");
        const offer: BoxFillOffer = {
          fill: encodeBase64url(box.fill),
          key: encodeBase64url(box.key),
          origin: options.origin ?? FRAME,
          top: options.top ?? TOP,
          field: "password",
          username: true,
          ...(options.fresh === true ? { new: true as const } : {}),
        };
        const sealed = await pod.answer({
          runId: box.run,
          offer,
          ...(options.account === undefined ? {} : { account: options.account }),
          made: () => {
            flags.told += 1;
          },
          ended: (how) => {
            flags.ended.push(how);
          },
          expires: Date.now() + HOUR,
          open: options.open ?? (() => true),
          vetoed: options.vetoed ?? (() => flags.vetoed),
        });
        return { sealed, box, offer };
      },
    };
    await run(rig);
  });
}

/** What the filler types from a seal: the same opening the box's filler does. */
function typed(box: ReturnType<typeof fillKeyFor>, offer: BoxFillOffer, sealed: string) {
  return box.fillKey.openFill({
    fill: box.fill,
    field: "password",
    origin: offer.origin,
    top: offer.top,
    now: Date.now(),
    sealed: decodeBase64url(sealed) ?? new Uint8Array(),
  });
}

describe("the pod's answer", () => {
  it("fills away, with no device connected and `logins` held: the filler types the saved username and password", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person));
      const { sealed, box, offer } = await rig.ask();
      expect(sealed).toBeDefined();
      expect(typed(box, offer, sealed ?? "")).toMatchObject({ ok: true, kind: "login", username: FIXTURE_USERNAME, password: FIXTURE_PASSWORD });
      expect(rig.state.waited).not.toContain(POD_WAIT_MS);
    });
  });

  it("gives a connected device its twenty seconds first, and stands down when a device answered during them", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person));
      rig.state.deviceOnline = true;
      expect((await rig.ask()).sealed).toBeDefined();
      expect(rig.state.waited).toEqual([POD_WAIT_MS]);
      rig.state.deviceAnswers = true;
      expect((await rig.ask()).sealed).toBeUndefined();
      expect(rig.lines.some((line) => line.includes('"why":"device_answered"'))).toBe(true);
    });
  });

  it("stands down for a request a device answered meanwhile, however it found out", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person));
      expect((await rig.ask({ open: () => false })).sealed).toBeUndefined();
    });
  });

  it("answers nothing in the default mode: no seal, no log line", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person));
      rig.state.on = false;
      expect((await rig.ask()).sealed).toBeUndefined();
      expect(rig.lines).toEqual([]);
    });
  });

  it("answers nothing where `logins` is not held, and counts nothing against the day: the request stays open for a device", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person));
      expect((await rig.ask()).sealed).toBeUndefined();
      expect(rig.lines.some((line) => line.includes('"why":"no_lease"'))).toBe(true);
      expect(rig.state.spent).toBe(0);
    }, false);
  });

  it("counts one answer in the day for a fill it makes, and none for a site no copy is filed under", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person));
      expect((await rig.ask({ origin: "https://login.example.org", top: "https://login.example.org" })).sealed).toBeUndefined();
      expect(rig.state.spent).toBe(0);
      expect((await rig.ask()).sealed).toBeDefined();
      expect(rig.state.spent).toBe(1);
    });
  });

  it("never answers a request a device vetoed (never_fill or vault_unreadable), at once or when the veto comes during the wait or while it counts", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person));
      // Vetoed before the pod looks, with no device to wait for.
      rig.state.vetoed = true;
      expect((await rig.ask()).sealed).toBeUndefined();
      expect(rig.lines.some((line) => line.includes('"why":"vetoed"'))).toBe(true);
      expect(rig.state.spent).toBe(0);
      // A device is connected; its veto arrives during the twenty seconds, and the pod does not answer when they are over.
      rig.state.vetoed = false;
      rig.state.deviceOnline = true;
      rig.state.duringWait = () => {
        rig.state.vetoed = true;
      };
      expect((await rig.ask()).sealed).toBeUndefined();
      expect(rig.state.waited).toEqual([POD_WAIT_MS]);
      expect(rig.state.spent).toBe(0);
      // A veto that arrives after the wait, while the answer is counted, stops the seal too.
      rig.state.vetoed = false;
      rig.state.deviceOnline = false;
      rig.state.duringWait = undefined;
      rig.state.duringSpend = () => {
        rig.state.vetoed = true;
      };
      expect((await rig.ask()).sealed).toBeUndefined();
      expect(rig.lines.filter((line) => line.includes('"why":"vetoed"'))).toHaveLength(3);
      // Without a veto the same request is answered.
      rig.state.vetoed = false;
      rig.state.duringSpend = undefined;
      expect((await rig.ask()).sealed).toBeDefined();
    });
  });

  it("keeps at most 256 copies: an item past them is refused too_many, one already kept still replaces", async () => {
    await withPod(async (rig) => {
      const base = podCopy(rig.person);
      const item = (n: number) => `item${String(n).padStart(18, "0")}`;
      for (let n = 0; n < 256; n += 1) {
        expect(rig.store.put({ ...base.put, item: item(n) }), `copy ${n}`).toBe("kept");
      }
      expect(rig.store.put({ ...base.put, item: item(256) })).toBe("too_many");
      expect(rig.store.put({ ...base.put, item: item(3), version: base.put.version + 1 })).toBe("kept");
      expect(rig.store.list()).toHaveLength(256);
      rig.store.drop(item(0));
      expect(rig.store.put({ ...base.put, item: item(256) })).toBe("kept");
    });
  });

  it("finds nothing after a drop, and nothing for a site no copy is filed under", async () => {
    await withPod(async (rig) => {
      const copy = podCopy(rig.person);
      rig.put(copy);
      expect((await rig.ask({ origin: "https://login.example.org", top: "https://login.example.org" })).sealed).toBeUndefined();
      rig.store.drop(copy.item);
      expect((await rig.ask()).sealed).toBeUndefined();
      expect(rig.lines.filter((line) => line.includes('"why":"no_copy"'))).toHaveLength(2);
      expect(rig.store.list()).toEqual([]);
    });
  });

  it("keeps a copy to a put at its version or higher, and refuses a put below it as stale_item", async () => {
    await withPod(async (rig) => {
      const first = podCopy(rig.person, { version: 2 });
      expect(rig.put(first)).toBe("kept");
      expect(rig.put(podCopy(rig.person, { version: 1 }, first.item))).toBe("stale_item");
      expect(rig.store.list()).toEqual([{ item: first.item, version: 2, epoch: first.epoch }]);
      expect(rig.put(podCopy(rig.person, { version: 2 }, first.item))).toBe("kept");
      expect(rig.put(podCopy(rig.person, { version: 3, password: "second-password" }, first.item))).toBe("kept");
      expect(rig.store.list()).toEqual([{ item: first.item, version: 3, epoch: first.epoch }]);
    });
  });

  it("is refused on a host the person never fills, and for a page on another domain than the frame", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person, { neverFill: ["pay.example.com"] }));
      expect((await rig.ask({ origin: "https://pay.example.com", top: "https://pay.example.com" })).sealed).toBeUndefined();
      expect(rig.lines.some((line) => line.includes('"code":"never_fill"'))).toBe(true);
      expect((await rig.ask({ top: "https://evil.test" })).sealed).toBeUndefined();
    });
  });

  it("offers no copy for one customer's form framed on another customer's page of a shared host, counts nothing, and fills on the customer's own (rule 181)", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person, { origins: ["https://acme.zendesk.com"] }));
      // one customer's frame on another's page: not one login site (the core's rule 301, step 5), so nothing is counted or sent to the core to be refused
      const crossed = await rig.ask({ origin: "https://acme.zendesk.com", top: "https://other.zendesk.com" });
      expect(crossed.sealed).toBeUndefined();
      expect(rig.lines.some((line) => line.includes('"code":'))).toBe(false);
      expect(rig.state.spent).toBe(0);
      // the customer's own host and its www. twin are one login site
      const own = await rig.ask({ origin: "https://acme.zendesk.com", top: "https://www.acme.zendesk.com" });
      expect(typed(own.box, own.offer, own.sealed ?? "")).toMatchObject({ username: FIXTURE_USERNAME });
    });
  });

  it("picks the login this run already filled at the origin, else the newest version, ties by item id", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person, { version: 1, username: "older@example.com" }));
      rig.put(podCopy(rig.person, { version: 2, username: "newer@example.com" }));
      const first = await rig.ask();
      expect(typed(first.box, first.offer, first.sealed ?? "")).toMatchObject({ username: "newer@example.com" });
      // A newer one arrives, and the run goes on with the one it used at this origin; another run starts with the newest.
      rig.put(podCopy(rig.person, { version: 5, username: "newest@example.com" }));
      const again = await rig.ask();
      expect(typed(again.box, again.offer, again.sealed ?? "")).toMatchObject({ username: "newer@example.com" });
      const other = await rig.ask({ run: "run-2" });
      expect(typed(other.box, other.offer, other.sealed ?? "")).toMatchObject({ username: "newest@example.com" });
    });
  });

  it("moves on to the next copy filed under the site when the core refuses the newest, and logs the core's code", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person, { version: 1, username: "exact@example.com" }));
      // the newest copy is kept for another port of the site: the core refuses it for this origin (`wrong_origin`)
      rig.put(podCopy(rig.person, { version: 2, username: "port@example.com", origins: ["https://login.example.com:8443"] }));
      const answered = await rig.ask();
      expect(answered.sealed).toBeDefined();
      expect(typed(answered.box, answered.offer, answered.sealed ?? "")).toMatchObject({ username: "exact@example.com" });
      expect(rig.lines.some((line) => line.includes('"code":"wrong_origin"') && line.includes('"tried":1'))).toBe(true);
      // one request, one answer counted in the day, whatever the tries
      expect(rig.state.spent).toBe(1);
    });
  });

  it("seals only a copy's own pages and their www. twin: another page of the site is the core's wrong_origin, and the next copy is tried (change allow-origin-site-once)", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person, { version: 1, username: "own@example.com", origins: ["https://accounts.example.com"] }));
      // kept for login.example.com: a device asks once before it is used at accounts.example.com, so the pod does not fill it there
      rig.put(podCopy(rig.person, { version: 2, username: "other-page@example.com", origins: [FRAME] }));
      const answered = await rig.ask({ origin: "https://accounts.example.com", top: TOP });
      expect(typed(answered.box, answered.offer, answered.sealed ?? "")).toMatchObject({ username: "own@example.com" });
      expect(rig.lines.some((line) => line.includes('"code":"wrong_origin"') && line.includes('"tried":1'))).toBe(true);
      // the www. twin of a copy's own origin is filled, in another run
      const twin = await rig.ask({ origin: "https://www.login.example.com", top: TOP, run: "run-2" });
      expect(typed(twin.box, twin.offer, twin.sealed ?? "")).toMatchObject({ username: "other-page@example.com" });
    });
  });

  it("answers nothing when every copy filed under the site is refused, and the request stays open", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person, { version: 1, origins: ["https://login.example.com:8443"] }));
      rig.put(podCopy(rig.person, { version: 2, origins: ["https://login.example.com:9443"] }));
      expect((await rig.ask()).sealed).toBeUndefined();
      expect(rig.lines.filter((line) => line.includes('"code":"wrong_origin"'))).toHaveLength(2);
      expect(rig.lines.some((line) => line.includes('"why":"refused"'))).toBe(true);
    });
  });

  it("stops at 10 logins and at 30 answers for a run, and at the day's count, leaving the request open", async () => {
    await withPod(async (rig) => {
      for (let n = 0; n < POD_LOGINS_PER_RUN + 1; n += 1) {
        rig.put(podCopy(rig.person, { origins: [`https://login.site-${n}.com`] }));
      }
      for (let n = 0; n < POD_LOGINS_PER_RUN; n += 1) {
        const origin = `https://login.site-${n}.com`;
        expect((await rig.ask({ origin, top: origin })).sealed, `login ${n}`).toBeDefined();
      }
      const eleventh = `https://login.site-${POD_LOGINS_PER_RUN}.com`;
      expect((await rig.ask({ origin: eleventh, top: eleventh })).sealed).toBeUndefined();
      expect(rig.lines.some((line) => line.includes('"why":"capped_logins"'))).toBe(true);
      // The same login again and again: 30 answers in all, the first ten of them above.
      for (let n = POD_LOGINS_PER_RUN; n < POD_ANSWERS_PER_RUN; n += 1) {
        expect((await rig.ask({ origin: "https://login.site-0.com", top: "https://login.site-0.com" })).sealed, `answer ${n}`).toBeDefined();
      }
      expect((await rig.ask({ origin: "https://login.site-0.com", top: "https://login.site-0.com" })).sealed).toBeUndefined();
      expect(rig.lines.some((line) => line.includes('"why":"capped_answers"'))).toBe(true);
      // Another run has its own; the account's day, used up, ends it for every run.
      expect((await rig.ask({ run: "run-9" })).sealed).toBeUndefined();
      rig.put(podCopy(rig.person));
      rig.state.day = "day";
      expect((await rig.ask({ run: "run-10" })).sealed).toBeUndefined();
      expect(rig.lines.some((line) => line.includes('"why":"day"'))).toBe(true);
    });
  });
});

describe("a login the pod makes for a new password's field (rules 1164 and 1165)", () => {
  const Fresh = { fresh: true } as const;

  it("makes one for a new field at a site with no copy, files it made, and fills a password the filler types, with no wait for a device", async () => {
    await withPod(async (rig) => {
      rig.state.deviceOnline = true;
      const { sealed, box, offer } = await rig.ask({ ...Fresh, account: "ana@example.com" });
      expect(sealed).toBeDefined();
      expect(rig.state.waited).not.toContain(POD_WAIT_MS);
      expect(rig.state.grants).toEqual([{ runId: "run-1", site: "example.com", username: "ana@example.com" }]);
      expect(rig.state.made).toBe(1);
      expect(rig.state.told).toBe(1);
      const kept = rig.store.list();
      expect(kept).toHaveLength(1);
      expect(kept[0]).toMatchObject({ version: 1, made: true });
      expect(rig.store.candidates("example.com")).toHaveLength(1);
      const filled = typed(box, offer, sealed ?? "");
      expect(filled).toMatchObject({ ok: true, kind: "login", username: "ana@example.com" });
      expect(filled.ok && filled.kind === "login" ? (filled.password ?? "").length : 0).toBeGreaterThanOrEqual(24);
      expect(rig.state.spent).toBe(1);
    });
  });

  it("opens one confirmation and makes nothing until the person's device has answered it and `logins` is held", async () => {
    await withPod(async (rig) => {
      let confirm: (end: "done") => void = () => undefined;
      rig.state.grantEnd = new Promise((resolve) => {
        confirm = resolve;
      });
      const asking = rig.ask({ ...Fresh, account: "ana@example.com" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(rig.state.grants).toHaveLength(1);
      expect(rig.state.made).toBe(0);
      expect(rig.state.spent).toBe(0);
      // the device sent its `logins` sub-intent before its answer, in that order
      const frame = rig.person.session(rig.keys.activationKey, { kind: "sub", scopes: [rig.person.current("logins")] });
      const opened = await rig.keys.openSession(
        decodeBase64url(frame.intent) ?? new Uint8Array(),
        decodeBase64url(frame.sealedKeys) ?? new Uint8Array(),
        async () => rig.person.heads,
      );
      expect(opened.ok).toBe(true);
      confirm("done");
      const { sealed } = await asking;
      expect(sealed).toBeDefined();
      expect(rig.state.made).toBe(1);
    }, false);
  });

  it("makes nothing when the card is confirmed but no `logins` was signed with it", async () => {
    await withPod(async (rig) => {
      const { sealed } = await rig.ask(Fresh);
      expect(sealed).toBeUndefined();
      expect(rig.state.made).toBe(0);
      expect(rig.state.spent).toBe(0);
      expect(rig.lines.some((line) => line.includes('"why":"no_lease"'))).toBe(true);
    }, false);
  });

  it("ends the request with the task told so when the person says not now, and makes nothing", async () => {
    await withPod(async (rig) => {
      rig.state.grantEnd = Promise.resolve("declined");
      const { sealed } = await rig.ask(Fresh);
      expect(sealed).toBeUndefined();
      expect(rig.state.ended).toEqual(["declined"]);
      expect(rig.state.made).toBe(0);
      expect(rig.state.spent).toBe(0);
      expect(rig.lines.some((line) => line.includes('"why":"declined"'))).toBe(true);
    });
  });

  it("ends the request as expired when nobody answered the card", async () => {
    await withPod(async (rig) => {
      rig.state.grantEnd = Promise.resolve("expired");
      const { sealed } = await rig.ask(Fresh);
      expect(sealed).toBeUndefined();
      expect(rig.state.ended).toEqual(["expired"]);
      expect(rig.state.made).toBe(0);
    });
  });

  it("answers nothing, and leaves the card to its own end, when the request ends first", async () => {
    await withPod(async (rig) => {
      rig.state.grantEnd = new Promise(() => undefined);
      let live = true;
      setTimeout(() => {
        live = false;
      }, 20);
      const { sealed } = await rig.ask({ ...Fresh, open: () => live });
      expect(sealed).toBeUndefined();
      expect(rig.state.grants).toHaveLength(1);
      expect(rig.state.ended).toEqual([]);
      expect(rig.state.made).toBe(0);
    });
  });

  it("makes a password alone when the task named no account, and the copy it keeps opens only to the same login in a later fill", async () => {
    await withPod(async (rig) => {
      const first = await rig.ask(Fresh);
      const password = (() => {
        const filled = typed(first.box, first.offer, first.sealed ?? "");
        return filled.ok && filled.kind === "login" ? filled.password : undefined;
      })();
      expect(password).toBeDefined();
      const confirm = await rig.ask({ ...Fresh, run: first.box.run });
      expect(rig.state.made).toBe(1);
      const again = typed(confirm.box, confirm.offer, confirm.sealed ?? "");
      expect(again).toMatchObject({ ok: true, kind: "login", password });
      expect(rig.store.list()).toHaveLength(1);
    });
  });

  it("fills the second new field of the run from the made copy and makes no other, without waiting for a device", async () => {
    await withPod(async (rig) => {
      await rig.ask({ ...Fresh, run: "run-1" });
      rig.state.deviceOnline = true;
      expect((await rig.ask({ ...Fresh, run: "run-1" })).sealed).toBeDefined();
      expect(rig.state.made).toBe(1);
      expect(rig.state.waited).not.toContain(POD_WAIT_MS);
      expect(rig.store.list()).toHaveLength(1);
    });
  });

  it("makes none for a current password's field with no copy: it is no_copy as it was", async () => {
    await withPod(async (rig) => {
      expect((await rig.ask()).sealed).toBeUndefined();
      expect(rig.state.made).toBe(0);
      expect(rig.store.list()).toEqual([]);
      expect(rig.lines.some((line) => line.includes('"why":"no_copy"'))).toBe(true);
    });
  });

  it("makes a new login at a site a device already has a copy for, and never fills the device's password into a new field", async () => {
    await withPod(async (rig) => {
      const copy = podCopy(rig.person);
      rig.put(copy);
      rig.state.deviceOnline = true;
      const { sealed, box, offer } = await rig.ask(Fresh);
      expect(rig.state.made).toBe(1);
      expect(rig.state.waited).not.toContain(POD_WAIT_MS);
      const filled = typed(box, offer, sealed ?? "");
      expect(filled).toMatchObject({ ok: true, kind: "login" });
      expect(filled.ok && filled.kind === "login" ? filled.password : undefined).not.toBe(FIXTURE_PASSWORD);
      expect(rig.store.list().map((each) => each.item)).toContain(copy.item);
      expect(rig.store.list()).toHaveLength(2);
      // the confirm field fills the made login, not the device's, even where the device's is the newer version
      const confirm = await rig.ask({ ...Fresh, run: box.run });
      const again = typed(confirm.box, confirm.offer, confirm.sealed ?? "");
      expect(again.ok && again.kind === "login" ? again.password : undefined).toBe(filled.ok && filled.kind === "login" ? filled.password : "x");
      expect(rig.state.made).toBe(1);
    });
  });

  it("makes none past three logins in a run, or past the account's twenty in a day, and leaves the request open", async () => {
    await withPod(async (rig) => {
      for (const host of ["a", "b", "c"]) {
        expect((await rig.ask({ ...Fresh, origin: `https://login.${host}.example`, top: `https://www.${host}.example` })).sealed).toBeDefined();
      }
      expect(POD_MAKES_PER_RUN).toBe(3);
      const over = await rig.ask({ ...Fresh, origin: "https://login.d.example", top: "https://www.d.example" });
      expect(over.sealed).toBeUndefined();
      expect(rig.state.made).toBe(3);
      expect(rig.lines.some((line) => line.includes('"why":"capped_makes"'))).toBe(true);
    });
    await withPod(async (rig) => {
      const day = new Date().toISOString().slice(0, 10);
      for (let used = 0; used < POD_MAKES_PER_DAY; used += 1) {
        rig.store.countMake(day);
      }
      expect((await rig.ask({ ...Fresh, run: "another-run" })).sealed).toBeUndefined();
      expect(rig.state.made).toBe(0);
      expect(rig.store.makesOn(day)).toBe(POD_MAKES_PER_DAY);
    });
  });

  it("stores nothing and leaves the request open when the core refuses (no logins held), and counts nothing", async () => {
    await withPod(async (rig) => {
      expect((await rig.ask(Fresh)).sealed).toBeUndefined();
      expect(rig.state.made).toBe(0);
      expect(rig.store.list()).toEqual([]);
      expect(rig.state.spent).toBe(0);
    }, false);
    await withPod(async (rig) => {
      // the core's own refusal: a page of another site than the frame is wrong_origin, nothing is kept
      const refused = await rig.ask({ ...Fresh, origin: "https://login.example.com", top: "https://www.example.org" });
      expect(refused.sealed).toBeUndefined();
      expect(rig.store.list()).toEqual([]);
      expect(rig.store.makesOn(new Date().toISOString().slice(0, 10))).toBe(0);
    });
  });

  it("is the pod's in the default mode never: where the mode keeps no copies it makes nothing", async () => {
    await withPod(async (rig) => {
      rig.state.on = false;
      expect((await rig.ask(Fresh)).sealed).toBeUndefined();
      expect(rig.state.made).toBe(0);
      expect(rig.lines).toEqual([]);
    });
  });

  it("writes ids, codes and counts alone when it makes: no password, no username, no address", async () => {
    await withPod(async (rig) => {
      await rig.ask({ ...Fresh, account: "ana@example.com" });
      await rig.ask({ ...Fresh, origin: "https://login.example.org", top: "https://www.example.org" });
      const everything = rig.lines.join("\n");
      for (const secret of ["ana@example.com", "example.com", "example.org"]) {
        expect(everything).not.toContain(secret);
      }
      const row = rig.store.list()[0];
      expect(Object.keys(row ?? {}).sort()).toEqual(["epoch", "item", "made", "version"]);
    });
  });

  it("hands onward a result with no member that could hold a password or a username", () => {
    // Adding a member to what a make gives breaks this at compile time: each must be named here, and none is a password, a username or an address.
    const members = { item: true, version: true, epoch: true, domains: true, copy: true, sealed: true } satisfies Record<keyof PodMade, true>;
    expect(Object.keys(members).sort()).toEqual(["copy", "domains", "epoch", "item", "sealed", "version"]);
    expect(Object.keys(members).some((name) => /password|username|account|origin/iu.test(name))).toBe(false);
  });
});

describe("what a made copy survives and who is given it", () => {
  it("is kept by a drop, replaced by a device's put of the item at its version or higher, and counted in the 256", async () => {
    await withPod(async (rig) => {
      const first = await rig.ask({ fresh: true });
      expect(first.sealed).toBeDefined();
      const made = rig.store.list()[0];
      expect(made?.made).toBe(true);
      expect(rig.store.drop(made?.item ?? "")).toBe("made_kept");
      expect(rig.store.list()).toHaveLength(1);
      expect(rig.store.drop("AAAAAAAAAAAAAAAAAAAAAA")).toBe("absent");
      const stored = rig.store.stored(made?.item ?? "");
      const put = podCopy(rig.person, { origins: ["https://login.example.com"] });
      expect(rig.store.put({ ...put.put, item: made?.item ?? "", version: 1 })).toBe("kept");
      expect(rig.store.list()[0]).not.toHaveProperty("made");
      expect(rig.store.stored(made?.item ?? "")?.made).toBe(false);
      expect(stored?.made).toBe(true);
      expect(rig.store.drop(made?.item ?? "")).toBe("dropped");
      expect(rig.store.list()).toEqual([]);
    });
  });

  it("gives a made row's copy to a device that asks, and no other row's", async () => {
    await withPod(async (rig) => {
      await rig.ask({ fresh: true });
      const made = rig.store.list()[0];
      expect(rig.store.madeCopy(made?.item ?? "")).toMatchObject({ item: made?.item, version: 1 });
      const device = podCopy(rig.person, { origins: ["https://login.example.org"] });
      rig.put(device);
      expect(rig.store.madeCopy(device.item)).toBeUndefined();
      expect(rig.store.madeCopy("AAAAAAAAAAAAAAAAAAAAAA")).toBeUndefined();
    });
  });

  it("lists made entries and `makes` in the frame, which the protocol lowers for a connection that did not say pod_made", async () => {
    await withPod(async (rig) => {
      await rig.ask({ fresh: true });
      rig.put(podCopy(rig.person, { origins: ["https://login.example.org"] }));
      const frame = rig.store.frame(true, { makes: true });
      expect(frame).toMatchObject({ on: true, makes: true });
      expect(frame.logins.filter((each) => each.made === true)).toHaveLength(1);
      expect(rig.store.frame(false, { makes: true })).toEqual({ type: "pod_logins", on: false, logins: [] });
      const speaking = decodeServerFrame(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["vault_pod", "pod_made"]) }));
      expect(speaking.ok && speaking.frame.type === "pod_logins" ? speaking.frame.makes : undefined).toBe(true);
      const silent = decodeServerFrame(encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["vault_pod"]) }));
      expect(JSON.stringify(silent)).not.toMatch(/makes|made/u);
    });
  });
});

describe("what the pod writes", () => {
  it("is ids, codes, counts and durations only: no password, username or address, in a log line or in the table's plain columns", async () => {
    await withPod(async (rig) => {
      rig.put(podCopy(rig.person, { neverFill: ["pay.example.com"] }));
      await rig.ask();
      await rig.ask({ origin: "https://pay.example.com", top: "https://pay.example.com" });
      await rig.ask({ origin: "https://login.example.org", top: "https://login.example.org" });
      rig.store.drop(rig.store.list()[0]?.item ?? "");
      await rig.ask();
      expect(rig.lines.length).toBeGreaterThan(0);
      const everything = rig.lines.join("\n");
      for (const secret of [FIXTURE_PASSWORD, FIXTURE_USERNAME, "pod.fixture", "example.com", "example.org", "pay."]) {
        expect(everything, `a log line holds ${secret}`).not.toContain(secret);
      }
      const events = new Set(rig.lines.map((line) => (JSON.parse(line) as { event: string }).event));
      expect([...events]).toEqual(["pod.fill"]);
      const fields = new Set(rig.lines.flatMap((line) => Object.keys(JSON.parse(line) as object)));
      expect([...fields].sort()).toEqual(["answers", "code", "event", "logins", "ms", "ok", "tried", "why"]);
    });
  });

  it("keeps the copy as the bytes the device put, and the columns beside it are ids and numbers", async () => {
    await withPod(async (rig) => {
      const copy = podCopy(rig.person);
      rig.put(copy);
      expect(rig.store.stored(copy.item)?.sealed).toEqual(copy.sealed);
      expect(new TextDecoder("latin1").decode(copy.sealed)).not.toContain(FIXTURE_PASSWORD);
      expect(rig.store.candidates("example.com")).toEqual([{ item: copy.item, version: 1, epoch: copy.epoch }]);
      rig.store.clear();
      expect(rig.store.list()).toEqual([]);
    });
  });
});

describe("the pod's wait", () => {
  it("ends the moment the request is no longer open, not at the end of the twenty seconds", async () => {
    vi.useFakeTimers();
    try {
      let open = true;
      const waiting = waitWhile(POD_WAIT_MS, () => open);
      await vi.advanceTimersByTimeAsync(3000);
      open = false;
      await vi.advanceTimersByTimeAsync(1000);
      await expect(waiting).resolves.toBe(false);
      // Left open it lasts the whole time and says so.
      const whole = waitWhile(POD_WAIT_MS, () => true);
      await vi.advanceTimersByTimeAsync(POD_WAIT_MS - 1);
      let done = false;
      void whole.then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      await expect(whole).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
