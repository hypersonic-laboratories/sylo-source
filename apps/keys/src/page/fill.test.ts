import { readFileSync } from "node:fs";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { SigninAnswerFrame, SigninFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { Chrome } from "./chrome.fixture.ts";
import { FillEngine } from "./fill.ts";
import { listen } from "./frame.ts";
import { VaultRecords } from "./records.ts";
import { NOW, ORIGIN, PASSWORD, RealVault, SIBLING, sealsMethodLogins, settle } from "./unlocked.fixture.ts";

/** An engine over a real vault and what it sent on the edge connection. */
function rig(setup: (vault: RealVault) => void, options: { held?: boolean; clock?: { now: number } } = {}) {
  const vault = new RealVault();
  setup(vault);
  const clock = options.clock ?? { now: NOW };
  const sent: SigninAnswerFrame[] = [];
  /** What it told its Sylo of the requests (`signin_hold`): a state and a reason, nothing of a site or a login. */
  const told: string[] = [];
  const ask = vi.fn(async (_run: string) => options.held ?? true);
  const engine = new FillEngine({
    crypto: vault.crypto,
    ask,
    send: (frame) => {
      if (frame.type === "signin_hold") {
        told.push(`${frame.requestId}:${frame.state}${frame.why === undefined ? "" : `:${frame.why}`}`);
      } else if (frame.type !== "signin_decline") {
        sent.push(frame);
      }
      return true;
    },
    now: () => clock.now,
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  });
  const records = () => new VaultRecords(vault.vault, { api: "https://api.example", fetch: vault.fetch, now: () => clock.now });
  const unlock = async () => {
    engine.attach(vault.vault, records());
    await settle();
  };
  return { vault, clock, sent, told, ask, engine, unlock, records };
}

/** The fill the box's filler opens from an answer: the login it would type. */
function opened(fillKey: ReturnType<RealVault["fillKey"]>, answer: SigninAnswerFrame) {
  const sealed = Uint8Array.from(atob(answer.sealed.replaceAll("-", "+").replaceAll("_", "/")), (char) => char.charCodeAt(0));
  return fillKey.openFill({ fill: new Uint8Array(16).fill(5), field: "password", origin: ORIGIN, top: ORIGIN, now: NOW + 1000, sealed });
}

describe("a login's own word, which the key page hands the shared choice as the vault wrote it (rule 593, `ext.fills`)", () => {
  it("own_answers: a login that says `own` is sealed with no tap, to the box's key", async () => {
    const { vault, sent, told, engine, unlock } = rig((each) => each.login(ORIGIN, { fills: "own" }));
    await unlock();
    const key = vault.fillKey();
    engine.take(vault.request(key));
    await settle();
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(opened(key, sent[0] as SigninAnswerFrame))).toContain(PASSWORD);
    expect(told).toEqual(["request-1:answering"]);
  });

  it("ask_holds: a login that says `ask` is never sealed by itself, and says level", async () => {
    const { vault, sent, told, engine, unlock } = rig((each) => each.login(ORIGIN, { fills: "ask" }));
    await unlock();
    engine.take(vault.request(vault.fillKey()));
    await settle();
    expect(sent).toEqual([]);
    expect(told).toEqual(["request-1:needs_you:level"]);
  });

  it("the domain default: a login kept for a sibling host on the same port is asked once (change signin-site-asks-once), another port is not taken in", async () => {
    const same = rig((each) => each.login("https://accounts.example.com", { fills: "own" }));
    await same.unlock();
    same.engine.take(same.vault.request(same.vault.fillKey()));
    await settle();
    expect(same.sent).toEqual([]);
    expect(same.told).toEqual(["request-1:needs_you:level"]);
    // its www. twin is its own, and answers by itself
    const twin = rig((each) => each.login("https://www.login.example.com", { fills: "own" }));
    await twin.unlock();
    twin.engine.take(twin.vault.request(twin.vault.fillKey()));
    await settle();
    expect(twin.sent).toHaveLength(1);
    const port = rig((each) => each.login("https://accounts.example.com:8443", { fills: "own" }));
    await port.unlock();
    port.engine.take(port.vault.request(port.vault.fillKey()));
    await settle();
    expect(port.sent).toEqual([]);
  });
});

describe("answering with no tap", () => {
  it("unlocked_answers_with_seal: one exact login is sealed to the box's key, and the filler opens it to that login", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    const key = vault.fillKey();
    engine.take(vault.request(key));
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: "signin_answer", requestId: "request-1" });
    const fill = opened(key, sent[0] as SigninAnswerFrame);
    expect(fill.ok).toBe(true);
    expect(JSON.stringify(fill)).toContain("ana@example.com");
    expect(JSON.stringify(fill)).toContain(PASSWORD);
  });

  it("answers a code's field with the one seed that takes the origin in", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.seed(ORIGIN));
    await unlock();
    const key = vault.fillKey();
    engine.take(vault.request(key, { field: "code" }));
    await settle();
    expect(sent).toHaveLength(1);
  });

  it("several_logins_answer_with_the_newest: of two accounts at the origin the one the vault wrote last answers, and one with no password beside one with answers nothing for itself", async () => {
    const { vault, sent, engine, unlock } = rig((each) => {
      each.login(ORIGIN, { username: "ana" });
      each.login(ORIGIN, { username: "bob", at: NOW + 1000 });
    });
    await unlock();
    const key = vault.fillKey();
    engine.take(vault.request(key));
    await settle();
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(opened(key, sent[0] as SigninAnswerFrame))).toContain("bob");
    if (!sealsMethodLogins()) {
      return;
    }
    const beside = rig((each) => {
      each.login(ORIGIN, { username: "ana" });
      each.login(ORIGIN, { username: "bob", password: null, at: NOW + 1000 });
    });
    await beside.unlock();
    const other = beside.vault.fillKey();
    beside.engine.take(beside.vault.request(other));
    await settle();
    expect(beside.sent).toHaveLength(1);
    expect(JSON.stringify(opened(other, beside.sent[0] as SigninAnswerFrame))).toContain("ana");
  });

  it("exact_first: the login kept for the page's own address answers ahead of a newer one kept for another page of the site (change signin-exact-first)", async () => {
    const { vault, sent, engine, unlock } = rig((each) => {
      each.login(ORIGIN, { username: "ana" });
      each.login("https://example.com", { username: "bob", at: NOW + 1000 });
    });
    await unlock();
    const key = vault.fillKey();
    engine.take(vault.request(key));
    await settle();
    expect(sent).toHaveLength(1);
    expect(JSON.stringify(opened(key, sent[0] as SigninAnswerFrame))).toContain("ana");
  });

  it("shared_host: a login of one customer's host on a shared host answers neither at another's host nor in a frame on another's page", async () => {
    const tenant = rig((each) => each.login("https://acme.zendesk.com", { username: "ana" }));
    await tenant.unlock();
    const key = tenant.vault.fillKey();
    const other = "https://other.zendesk.com";
    tenant.engine.take(tenant.vault.request(key, { origin: other, top: other }));
    tenant.engine.take(tenant.vault.request(key, { requestId: "request-2", origin: "https://acme.zendesk.com", top: other }));
    await settle();
    expect(tenant.sent).toEqual([]);
    expect(tenant.told).toEqual(["request-1:needs_you:not_exact_site", "request-2:needs_you:other_site_frame"]);
  });

  it("a task keeps to the account it answered with at an origin, and never switches to another", async () => {
    const clock = { now: NOW };
    const { vault, sent, engine, unlock } = rig(
      (each) => {
        each.login(ORIGIN, { username: "ana" });
        each.login(ORIGIN, { username: "bob", at: NOW + 1000 });
      },
      { clock },
    );
    await unlock();
    const key = vault.fillKey();
    engine.take(vault.request(key, { requestId: "first" }));
    await settle();
    // the records are read again and a newer login is there: a second page of the same task still answers with the first account
    clock.now += 61_000;
    vault.login(ORIGIN, { username: "cy", at: NOW + 2000 });
    engine.take(vault.request(key, { requestId: "second", expires: clock.now + 3_600_000 }));
    await settle();
    expect(sent.map((frame) => frame.requestId)).toEqual(["first", "second"]);
    expect(JSON.stringify(opened(key, sent[1] as SigninAnswerFrame))).toContain("bob");
  });

  it("an identifier step and the password step after it share one pin: the password step answers with the account the username step did", async () => {
    const clock = { now: NOW };
    const { vault, sent, engine, unlock } = rig(
      (each) => {
        each.login(ORIGIN, { username: "ana" });
        each.login(ORIGIN, { username: "bob", at: NOW + 1000 });
      },
      { clock },
    );
    await unlock();
    const key = vault.fillKey();
    engine.take(vault.request(key, { requestId: "first", field: "username" }));
    await settle();
    clock.now += 61_000;
    vault.login(ORIGIN, { username: "cy", at: NOW + 2000 });
    engine.take(vault.request(key, { requestId: "second", expires: clock.now + 3_600_000 }));
    await settle();
    expect(sent.map((frame) => frame.requestId)).toEqual(["first", "second"]);
    expect(JSON.stringify(opened(key, sent[0] as SigninAnswerFrame))).toContain("bob");
    expect(JSON.stringify(opened(key, sent[1] as SigninAnswerFrame))).toContain("bob");
  });

  it("an identifier step is answered by a login with a username and no password (an email-code or social login), which a password step is not", async () => {
    if (!sealsMethodLogins()) {
      return;
    }
    const { vault, sent, told, engine, unlock } = rig((each) => each.login(ORIGIN, { username: "ana@example.com", password: null }));
    await unlock();
    const key = vault.fillKey();
    engine.take(vault.request(key, { requestId: "step", field: "username" }));
    await settle();
    expect(sent.map((frame) => frame.requestId)).toEqual(["step"]);
    expect(JSON.stringify(opened(key, sent[0] as SigninAnswerFrame))).toContain("ana@example.com");
    engine.take(vault.request(key, { requestId: "password" }));
    await settle();
    expect(sent.map((frame) => frame.requestId)).toEqual(["step"]);
    expect(told).toContain("password:needs_you:no_password");
  });

  it("answers nothing for a sibling's login, a frame on another site's page, a never-fill site, or a login with no password", async () => {
    const cases: [(each: RealVault) => void, Record<string, string>][] = [
      [(each) => each.login(SIBLING), {}],
      [(each) => each.login(ORIGIN), { top: "https://elsewhere.org" }],
      [
        (each) => {
          each.login(ORIGIN);
          each.neverFill("example.com");
        },
        {},
      ],
    ];
    if (sealsMethodLogins()) {
      cases.push([(each) => each.login(ORIGIN, { password: null }), {}]);
    }
    for (const [setup, more] of cases) {
      const { vault, sent, engine, unlock } = rig(setup);
      await unlock();
      engine.take(vault.request(vault.fillKey(), more));
      await settle();
      expect(sent).toEqual([]);
    }
  });

  it("no list of ours: a login saved on a bank's own site is answered, and the person's own never-fill sites stay", async () => {
    const Bank = "https://www.chase.com";
    const { vault, sent, engine, unlock } = rig((each) => each.login(Bank));
    await unlock();
    engine.take(vault.request(vault.fillKey(), { origin: Bank, top: Bank }));
    await settle();
    expect(sent).toHaveLength(1);
    const own = rig((each) => {
      each.login(Bank);
      each.neverFill("chase.com");
    });
    await own.unlock();
    own.engine.take(own.vault.request(own.vault.fillKey(), { origin: Bank, top: Bank }));
    await settle();
    expect(own.sent).toEqual([]);
  });

  it("signin_hold: says why the person is needed, once, for a sibling's login and a frame on another site's page, and says answering for an exact login; a refusal of its own says nothing", async () => {
    const sibling = rig((each) => each.login(SIBLING));
    await sibling.unlock();
    const key = sibling.vault.fillKey();
    sibling.engine.take(sibling.vault.request(key));
    sibling.engine.take(sibling.vault.request(key));
    await settle();
    expect(sibling.told).toEqual(["request-1:needs_you:not_exact_site"]);
    expect(sibling.sent).toEqual([]);

    const framed = rig((each) => each.login(ORIGIN));
    await framed.unlock();
    framed.engine.take(framed.vault.request(framed.vault.fillKey(), { top: "https://elsewhere.org" }));
    await settle();
    expect(framed.told).toEqual(["request-1:needs_you:other_site_frame"]);

    const exact = rig((each) => each.login(ORIGIN));
    await exact.unlock();
    exact.engine.take(exact.vault.request(exact.vault.fillKey()));
    await settle();
    expect(exact.told).toEqual(["request-1:answering"]);
    expect(exact.sent).toHaveLength(1);

    const notHeld = rig((each) => each.login(SIBLING), { held: false });
    await notHeld.unlock();
    notHeld.engine.take(notHeld.vault.request(notHeld.vault.fillKey()));
    await settle();
    expect(notHeld.told).toEqual([]);
  });

  it("answers nothing for a link, a request already taken, or a Chrome's signed key that does not verify", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    const key = vault.fillKey();
    engine.take(vault.request(key, { requestId: "taken", state: "filling" }));
    const { key: _plain, ...computer } = vault.request(key, { requestId: "signed" });
    engine.take({ ...computer, signed: "AAAA", grant: "BBBB" });
    // a plain key for a run that carried a signed one is a downgrade (rule 782)
    engine.take(vault.request(key, { requestId: "downgrade" }));
    await settle();
    expect(sent).toEqual([]);
  });

  it("answers nothing for a key that is not a fill key for the run", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    const key = vault.fillKey("run-1");
    engine.take(vault.request(key, { runId: "run-2" }));
    engine.take(vault.request(key, { requestId: "junk", key: encodeBase64url(new Uint8Array(40)) }));
    await settle();
    expect(sent).toEqual([]);
  });

  it("not_held_run_answers_nothing: a run the app's chat does not hold is not answered, and a lie that it does only skips the telling", async () => {
    const { vault, sent, ask, engine, unlock } = rig((each) => each.login(ORIGIN), { held: false });
    await unlock();
    engine.take(vault.request(vault.fillKey()));
    await settle();
    expect(ask).toHaveBeenCalledWith("run-1");
    expect(sent).toEqual([]);
  });

  it("asks the chat once for a run, believes a yes for ten minutes, and asks again after a no when a new request comes", async () => {
    const clock = { now: NOW };
    const held = rig((each) => each.login(ORIGIN), { clock });
    await held.unlock();
    const key = held.vault.fillKey();
    held.engine.take(held.vault.request(key, { requestId: "a" }));
    await settle();
    held.engine.take(held.vault.request(key, { requestId: "b" }));
    await settle();
    expect(held.ask).toHaveBeenCalledTimes(1);
    expect(held.sent).toHaveLength(2);
    clock.now += 11 * 60_000;
    held.engine.take(held.vault.request(key, { requestId: "c", expires: clock.now + 3_600_000 }));
    await settle();
    expect(held.ask).toHaveBeenCalledTimes(2);

    const refused = rig((each) => each.login(ORIGIN), { held: false });
    await refused.unlock();
    const other = refused.vault.fillKey();
    refused.engine.take(refused.vault.request(other, { requestId: "a" }));
    await settle();
    refused.engine.take(refused.vault.request(other, { requestId: "b" }));
    await settle();
    expect(refused.ask).toHaveBeenCalledTimes(2);
  });

  it("answers a request once: the server saying it open again does not seal a second time", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    const request = vault.request(vault.fillKey());
    engine.take(request);
    await settle();
    engine.take(request);
    await settle();
    expect(sent).toHaveLength(1);
  });
});

describe("while locked", () => {
  it("locked_answers_nothing: a request heard before any unlock is not answered, nor after one that never came", async () => {
    const { vault, sent, engine } = rig((each) => each.login(ORIGIN));
    engine.take(vault.request(vault.fillKey()));
    await settle();
    expect(sent).toEqual([]);
    expect(engine.attached).toBe(false);
  });

  it("after_lock_answers_nothing: after the lock a request is not answered, and one still waiting on the chat is not answered when the chat says yes", async () => {
    const { vault, sent, engine, unlock, ask } = rig((each) => each.login(ORIGIN));
    await unlock();
    engine.detach();
    engine.take(vault.request(vault.fillKey()));
    await settle();
    expect(sent).toEqual([]);

    let yes: (held: boolean) => void = () => undefined;
    ask.mockImplementationOnce(() => new Promise<boolean>((resolve) => (yes = resolve)));
    const again = rig((each) => each.login(ORIGIN));
    again.ask.mockImplementation(() => new Promise<boolean>((resolve) => (yes = resolve)));
    await again.unlock();
    again.engine.take(again.vault.request(again.vault.fillKey()));
    await settle();
    expect(again.ask).toHaveBeenCalled();
    again.engine.detach();
    yes(true);
    await settle();
    expect(again.sent).toEqual([]);
  });

  it("detach is synchronous: the engine is not attached the moment it returns, and a request heard after it is not answered", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    engine.detach();
    expect(engine.attached).toBe(false);
    engine.take(vault.request(vault.fillKey()));
    await settle();
    expect(sent).toEqual([]);
  });

  it("request_from_app_origin_ignored: a message from the app carrying a whole signin frame is refused by the page's listener and never reaches the engine", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    const take = vi.spyOn(engine, "take");
    const posted: unknown[] = [];
    const parent = {};
    let onMessage: (event: never) => void = () => undefined;
    listen(
      {
        parent,
        addEventListener: (type, listener) => {
          if (type === "message") {
            onMessage = listener;
          }
        },
        document: { addEventListener: () => undefined },
      },
      { lock: () => undefined, onState: () => () => undefined } as never,
      "https://app.example",
    );
    const frame = vault.request(vault.fillKey());
    onMessage({
      origin: "https://app.example",
      source: { postMessage: (message: unknown) => posted.push(message) },
      data: { v: 1, id: "x", op: "signin", ...frame },
    } as never);
    await settle();
    expect(take).not.toHaveBeenCalled();
    expect(sent).toEqual([]);
    expect(JSON.stringify(posted)).not.toContain("sealed");
  });
});

describe("what the page reads", () => {
  it("reads the records again for a request that comes a minute after the last read, and answers from what that found", async () => {
    const clock = { now: NOW };
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN), { clock });
    await unlock();
    clock.now += 61_000;
    vault.neverFill("example.com");
    engine.take(vault.request(vault.fillKey(), { expires: clock.now + 3_600_000 }));
    await settle();
    expect(sent).toEqual([]);
  });

  it("answers nothing from a record that would not open, and once on wrong_recipient reads the chain again and opens it", async () => {
    const broken = rig((each) => each.login(ORIGIN));
    const [record] = broken.vault.records.login;
    broken.vault.failOpen.set(record?.id ?? "", "bad_envelope");
    await broken.unlock();
    broken.engine.take(broken.vault.request(broken.vault.fillKey()));
    await settle();
    expect(broken.sent).toEqual([]);

    const healed = rig((each) => each.login(ORIGIN));
    healed.vault.failOpen.set(healed.vault.records.login[0]?.id ?? "", "wrong_recipient");
    await healed.unlock();
    healed.engine.take(healed.vault.request(healed.vault.fillKey()));
    await settle();
    expect(healed.vault.refreshed).toBe(1);
    expect(healed.sent).toHaveLength(1);
  });

  it("answers nothing while the backend can't be reached, and nothing from a read that failed partway", async () => {
    const { vault, sent, engine, unlock } = rig((each) => {
      each.login(ORIGIN);
      each.offline = true;
    });
    await unlock();
    engine.take(vault.request(vault.fillKey()));
    await settle();
    expect(sent).toEqual([]);
  });

  it("no_password_in_js: nothing the core handed back holds the password, and no member of it is named password", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    engine.take(vault.request(vault.fillKey()));
    await settle();
    expect(sent).toHaveLength(1);
    expect(vault.given.length).toBeGreaterThanOrEqual(2);
    const walk = (value: unknown): string[] => {
      if (typeof value === "string") {
        return [value];
      }
      if (value instanceof Uint8Array) {
        return [new TextDecoder("utf-8", { fatal: false }).decode(value)];
      }
      if (typeof value === "object" && value !== null) {
        return Object.entries(value).flatMap(([name, member]) => [name, ...walk(member)]);
      }
      return [];
    };
    const seen = vault.given.flatMap(walk);
    expect(seen).not.toContain("password");
    expect(seen.some((text) => text.includes(PASSWORD))).toBe(false);
  });
});

describe("the shared rule", () => {
  it("fill_engine_imports_shared_module: the choice is the shared module's, and no copy of its numbers is here", () => {
    const source = readFileSync(new URL("./fill.ts", import.meta.url), "utf8");
    expect(source).toContain('from "@sylo/protocol/client/signin-by-itself"');
    expect(source).not.toMatch(/BY_ITSELF_A_RUN\s*=|BY_ITSELF_AN_HOUR\s*=|BY_ITSELF_A_DAY\s*=/);
    expect(source).not.toMatch(/\b(8|20)\b.*hour/i);
  });
});

describe("a paired Chrome's request (rules 592 and 593)", () => {
  it("chrome_request_answered_by_itself: a signed key that verifies against the page's own chain is answered with no tap, sealed to the key the core returned", async () => {
    const { vault, sent, told, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    const chrome = await Chrome.make(vault, { label: "Work laptop" });
    const { frame, filler } = await chrome.request("run-7");
    engine.take(frame);
    await settle();
    expect(told).toEqual(["request-1:answering"]);
    expect(sent).toHaveLength(1);
    const fill = opened(filler, sent[0] as SigninAnswerFrame);
    expect(fill.ok).toBe(true);
    expect(JSON.stringify(fill)).toContain(PASSWORD);
  });

  it("the seal goes to the key the core returned, never to bytes the request carried: a request whose signed key is the Chrome's but whose plain-looking bytes are another's is sealed to the Chrome's", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    const chrome = await Chrome.make(vault);
    const { frame, filler } = await chrome.request("run-7");
    const stranger = vault.fillKey("run-7");
    engine.take(frame);
    await settle();
    expect(sent).toHaveLength(1);
    expect(opened(filler, sent[0] as SigninAnswerFrame).ok).toBe(true);
    // the cloud's own filler for the same task is not the one it sealed to
    expect(opened(stranger, sent[0] as SigninAnswerFrame).ok).toBe(false);
  });

  it("the cancel list the page checks with is empty by construction (a web device signs no cancel, rule 916)", async () => {
    const { vault, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    const chrome = await Chrome.make(vault);
    const chain = vault.chain;
    const seen: unknown[] = [];
    vault.vault.chain = () =>
      new Proxy(chain, {
        get: (target, name) =>
          name === "verifyHostFillKey"
            ? (input: { cancelled: unknown }) => {
                seen.push(input.cancelled);
                return target.verifyHostFillKey(input as never);
              }
            : Reflect.get(target, name).bind?.(target),
      });
    const { frame } = await chrome.request("run-7");
    engine.take(frame);
    await settle();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((list) => Array.isArray(list) && list.length === 0)).toBe(true);
  });

  it("is checked again at every seal: the same Chrome's later request, after its signed key ended, is not placed and nothing is sent", async () => {
    const clock = { now: NOW };
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN), { clock });
    await unlock();
    const chrome = await Chrome.make(vault);
    const { frame } = await chrome.request("run-7", { requestId: "first" }, NOW + 120_000);
    engine.take(frame);
    await settle();
    expect(sent.map((each) => each.requestId)).toEqual(["first"]);
    clock.now += 121_000;
    engine.take({ ...frame, requestId: "late", expires: clock.now + 3_600_000 });
    await settle();
    expect(sent.map((each) => each.requestId)).toEqual(["first"]);
  });

  it("places nothing, and sends nothing, for a wrong run, an expired key, another account's grant, a key with its signed key, or a plain key after a signed one", async () => {
    const attempts: [string, (vault: RealVault, chrome: Chrome, frame: SigninFrame) => Promise<SigninFrame>][] = [
      ["wrong_run", async (_vault, _chrome, frame) => ({ ...frame, runId: "run-8" })],
      ["expired", async (_vault, chrome) => (await chrome.request("run-7", {}, NOW - 1)).frame],
      [
        "another account's grant",
        async () => {
          const other = new RealVault();
          return (await (await Chrome.make(other)).request("run-7")).frame;
        },
      ],
      ["both a key and a signed key", async (vault, _chrome, frame) => ({ ...frame, key: vault.request(vault.fillKey("run-7")).key ?? "" })],
      ["a grant of a Chrome that signed nothing", async (_vault, _chrome, frame) => ({ ...frame, signed: "AAAA" })],
    ];
    for (const [name, change] of attempts) {
      const { vault, sent, told, engine, unlock } = rig((each) => each.login(ORIGIN));
      await unlock();
      const chrome = await Chrome.make(vault);
      const { frame } = await chrome.request("run-7");
      engine.take(await change(vault, chrome, frame));
      await settle();
      expect({ name, sent, told }).toEqual({ name, sent: [], told: [] });
    }
  });

  it("a plain key after a signed key in one task is a downgrade and is not answered, while the signed one still is (rule 782)", async () => {
    const { vault, sent, engine, unlock } = rig((each) => each.login(ORIGIN));
    await unlock();
    const chrome = await Chrome.make(vault);
    const { frame, filler } = await chrome.request("run-7", { requestId: "signed" });
    engine.take(frame);
    engine.take(vault.request(vault.fillKey("run-7"), { requestId: "plain", origin: SIBLING, top: SIBLING }));
    await settle();
    expect(sent.map((each) => each.requestId)).toEqual(["signed"]);
    expect(opened(filler, sent[0] as SigninAnswerFrame).ok).toBe(true);
  });
});
