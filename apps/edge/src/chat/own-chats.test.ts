// A person's own object's side of their chats (docs/specs/chats/v1.md, rules 5 to 8, 15, 17, 25, 26 and 29 to 32), over a chain, a backend and chats that a test
// sets (./test-own-chats.ts). What the routes check and the two real objects do together is in ./own-joint.test.ts.
import { CHATS_PROOF_HEADER, type ChatPassGiven } from "@sylo/protocol/chat";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PassRefused } from "./own-chats.ts";
import { OwnChatStore } from "./own-store.ts";
import { b64u, random } from "./test-chat.ts";
import { type Contact, OwnRig } from "./test-own-chats.ts";

const own = (name: string, test: (rig: OwnRig) => Promise<void>): void => it(name, () => OwnRig.run(test));
const HOME = random(16);

afterEach(() => {
  vi.restoreAllMocks();
});

function given(answer: ChatPassGiven | PassRefused): ChatPassGiven {
  if ("code" in answer) {
    throw new Error(`no pass: ${answer.code}`);
  }
  return answer;
}

/** A device's request to one of the four routes (rule 37), whose proof passes as the rig says (`proves`). */
function asksFor(rig: OwnRig, method: "GET" | "POST", route: string, body?: unknown): Request {
  const headers = { [CHATS_PROOF_HEADER]: b64u(random(80)), ...(route === "live" ? { upgrade: "websocket" } : {}) };
  const sent = body === undefined ? {} : { body: JSON.stringify(body) };
  return new Request(`https://edge.example.com/chats/${rig.id}/${route}`, { method, headers, ...sent });
}

/** A pause this object set before 1.6, under 1.54 in a relay, by a head's number: each chat in the list was told of it (rule 17). */
function pausedBefore(rig: OwnRig, head: number): void {
  new OwnChatStore(rig.storage).put("pause", { paused: true, changed: head, head });
  rig.storage.sql.exec("UPDATE own_chats SET pause = ?", head);
}

/** The person's Sylo moves to their computer, and this object starts again as its relay. */
function movedHome(rig: OwnRig): void {
  rig.head({ home: HOME });
  rig.restart(true);
}

/** The person's list is as long as it may be. */
function fillList(rig: OwnRig): void {
  rig.storage.sql.exec(
    `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9999)
      INSERT INTO own_chats (chat, other, rev, at, line, pause) SELECT 'd.' || i, 'o' || i, i + 10, 0, 9, 9 FROM n`,
  );
}

describe("a chat's ask (rule 15)", () => {
  own("is answered with the line as the backend has it, the pause and the head's number, and the chat is in the list from then on", async (rig) => {
    const ben = rig.contact();
    expect(await rig.asked(ben)).toEqual({ gone: false, paused: false, head: 3, rotations: 0, first: rig.self.first, tip: rig.self.tip });
    expect(rig.row(ben)).toMatchObject({ with: ben.id, newest: null, read: 0, unread: 0, muted: false, hidden: false, gone: false, spans: [] });
  });

  for (const [name, linked, change] of [
    ["a contact", true, undefined],
    ["somebody who is no contact", false, undefined],
    ["one who was removed", true, { list: "contacts", op: "remove", forget: false }],
    ["one who was blocked", true, { list: "blocked", op: "add", forget: false }],
  ] as const) {
    own(`is answered at once for ${name}, and the backend is asked once more after, since two may have linked since its last answer`, async (rig) => {
      const [ben, cleo] = [rig.contact(), rig.contact(linked)];
      await rig.asked(ben);
      if (change !== undefined) {
        rig.own.changed({ ...change, account: cleo.id });
      }
      await rig.settled();
      expect(await rig.asked(cleo)).toMatchObject({ gone: false });
      await rig.settled();
      const hidden = !linked || change !== undefined;
      expect([rig.asks.length, rig.row(cleo).hidden]).toEqual([1, hidden]);
      expect(await rig.alarm()).toBe(10_000);
      expect([rig.asks.length, rig.row(cleo).hidden, rig.own.due()]).toEqual([2, hidden, undefined]);
    });
  }

  own("asks no more of the backend when its first answer, asked for since the chat came, names no contact", async (rig) => {
    const cleo = rig.contact(false);
    await rig.asked(cleo);
    await rig.settled();
    expect([rig.asks.length, rig.row(cleo).hidden, rig.own.due()]).toEqual([1, true, undefined]);
  });

  own("puts a contact linked since the last answer in the list with the next one, and rings for what they wrote first", async (rig) => {
    await rig.chatted();
    const cleo = rig.contact();
    expect(await rig.asked(cleo)).toMatchObject({ gone: false });
    await rig.rings(cleo, 1);
    expect([rig.row(cleo).hidden, rig.alerts.length]).toEqual([true, 0]);
    expect(await rig.alarm()).toBe(10_000);
    expect(rig.row(cleo)).toMatchObject({ hidden: false, unread: 1, spans: [] });
    expect(rig.alerts).toHaveLength(1);
    // Once the last answer is older than that, the backend is asked at once.
    rig.now += 10_000;
    const dan = rig.contact();
    await rig.asked(dan);
    await rig.settled();
    expect(rig.row(dan).hidden).toBe(false);
  });

  own("is told the same of a contact, one who was removed, one who was blocked and one who never was, with the backend out of reach", async (rig) => {
    const phone = rig.device();
    given(await rig.pass(phone, rig.contact().id));
    const [ben, cleo, dan, eve] = [rig.contact(), rig.contact(), rig.contact(), rig.contact(false)];
    rig.now += 10_001;
    await rig.asked(rig.contact(), true);
    rig.own.changed({ list: "contacts", op: "remove", account: cleo.id, forget: false });
    rig.own.changed({ list: "blocked", op: "add", account: dan.id, forget: false });
    rig.now += 10_001;
    // From here on the backend doesn't answer at all.
    let answer = (): void => undefined;
    rig.selfMeanwhile = () =>
      new Promise<void>((resolve) => {
        answer = resolve;
      });
    const [first, ...others] = [await rig.asked(ben), await rig.asked(cleo), await rig.asked(dan), await rig.asked(eve)];
    expect(first).toMatchObject({ gone: false, tip: rig.self.tip });
    expect(others).toEqual([first, first, first]);
    expect([ben, cleo, dan, eve].map((each) => rig.row(each).hidden)).toEqual([false, true, true, true]);
    rig.selfMeanwhile = undefined;
    answer();
    await rig.settled();
  });

  own("fails the same for a contact and for one who was removed, while the backend never gave an answer", async (rig) => {
    const [ben, cleo] = [rig.contact(), rig.contact()];
    rig.selfFails = true;
    rig.own.changed({ list: "contacts", op: "remove", account: cleo.id, forget: false });
    for (const each of [ben, cleo, ben, cleo]) {
      await expect(rig.asked(each)).rejects.toThrow("the backend hasn't answered yet");
    }
    expect(rig.rows()).toEqual([]);
  });

  own("that comes again is answered by an answer at most 10000 ms old, and by none when the backend gives none", async (rig) => {
    const ben = await rig.chatted();
    rig.now += 9000;
    await rig.asked(ben, true);
    expect(rig.asks).toHaveLength(1);
    rig.now += 1001;
    rig.self.tip = { n: 1, id: random(32) };
    expect(await rig.asked(ben, true)).toMatchObject({ tip: rig.self.tip });
    expect(rig.asks).toHaveLength(2);
    rig.now += 10_001;
    rig.selfFails = true;
    await expect(rig.asked(ben, true)).rejects.toThrow("didn't answer");
    // The first ask of a chat is another matter: what is known is told.
    expect(await rig.asked(ben)).toMatchObject({ gone: false, tip: rig.self.tip });
  });

  own("that comes again after a lock-out is answered by an answer asked for since, however new the last one is", async (rig) => {
    const ben = await rig.chatted();
    rig.now += 1000;
    rig.selfFails = true;
    rig.head({ rotations: 1 });
    await rig.settled();
    // The last answer is a second old, and knows nothing of the lock-out.
    await expect(rig.asked(ben, true)).rejects.toThrow("didn't answer");
    rig.selfFails = false;
    rig.self.tip = { n: 1, id: random(32) };
    rig.now += 10_000;
    expect(await rig.asked(ben, true)).toMatchObject({ rotations: 1, tip: rig.self.tip });
  });

  own("is told that the account is gone by the backend's word alone, and nothing is kept", async (rig) => {
    const ben = rig.contact();
    rig.selfFails = true;
    await expect(rig.asked(ben)).rejects.toThrow();
    rig.selfFails = false;
    rig.unknown = true;
    rig.now += 10_000;
    expect(await rig.asked(ben)).toEqual({ gone: true });
    expect(rig.rows()).toEqual([]);
  });

  own("for another account, or with a name that isn't these two people's, is a fault", async (rig) => {
    const [ben, cleo] = [rig.contact(), rig.contact()];
    await expect(rig.own.chatAsks({ chat: ben.chat, account: cleo.id, other: ben.id, again: false })).rejects.toThrow("another account's");
    await expect(rig.own.chatAsks({ chat: cleo.chat, account: rig.id, other: ben.id, again: false })).rejects.toThrow("another account's");
    await expect(rig.own.chatRings({ ...rig.bell(ben, 1), chat: cleo.chat })).rejects.toThrow("another account's");
    expect(() => rig.own.chatSent({ chat: ben.chat, account: cleo.id, seq: 1, at: 1 })).toThrow("another account");
    expect(() => rig.own.chatOtherGone({ chat: cleo.chat, account: rig.id, other: ben.id })).toThrow("another account's");
    expect(rig.rows()).toEqual([]);
  });

  own("says no pause from 1.6, with the newest head's number, wherever the Sylo lives and whatever mode the object is in at that moment", async (rig) => {
    const ben = await rig.chatted();
    // The head that names a home is pinned, and the object is still the cloud's.
    rig.chain = { seq: 4, home: HOME, rotations: 0, devices: [] };
    expect(await rig.asked(ben)).toMatchObject({ paused: false, head: 4 });
    rig.restart(true);
    expect(await rig.asked(ben)).toMatchObject({ paused: false, head: 4 });
    // And back: the head that drops it is pinned, and the object is still the relay.
    rig.chain = { seq: 5, home: null, rotations: 0, devices: [] };
    expect(await rig.asked(ben)).toMatchObject({ paused: false, head: 5 });
    rig.restart(false);
    expect(await rig.asked(ben)).toMatchObject({ paused: false, head: 5 });
    expect(rig.chat(ben.chat).pauses).toEqual([]);
  });
});

describe("a pass (rules 5 to 8)", () => {
  own("sends to a contact, and its hash alone goes to the chat", async (rig) => {
    const [ben, phone] = [rig.contact(), rig.device()];
    const pass = given(await rig.pass(phone, ben.id));
    expect(pass).toMatchObject({ chat: ben.chat, can: "send", until: rig.now + 600_000 });
    const [placed] = rig.chat(ben.chat).passes;
    expect(placed).toMatchObject({ account: rig.id, other: ben.id, device: phone, kind: "send", until: pass.until });
    expect(JSON.stringify([rig.storage.sql.exec("SELECT * FROM own_chat_passes").toArray(), rig.logs])).not.toContain(pass.pass);
    expect(pass.pass).not.toBe(b64u(placed?.hash ?? random(32)));
  });

  own("is refused for the person's own account and for anybody who is no contact and in no row", async (rig) => {
    const phone = rig.device();
    expect(await rig.pass(phone, rig.id)).toEqual({ code: "invalid_request" });
    expect(await rig.pass(phone, rig.contact(false).id)).toEqual({ code: "no_contact" });
    expect(rig.chats.size).toBe(0);
  });

  own("counts a link made since the last answer, asked for again after 10000 ms and no sooner", async (rig) => {
    const [phone, ben] = [rig.device(), rig.contact(false)];
    expect(await rig.pass(phone, ben.id)).toEqual({ code: "no_contact" });
    rig.self.contacts?.push(ben.id);
    rig.now += 10_000;
    expect(await rig.pass(phone, ben.id)).toEqual({ code: "no_contact" });
    expect(rig.asks).toHaveLength(1);
    rig.now += 1;
    expect(given(await rig.pass(phone, ben.id)).can).toBe("send");
  });

  own("goes by the last answer while the backend is out of reach, and is refused when there is none", async (rig) => {
    const [phone, ben] = [rig.device(), rig.contact()];
    rig.selfFails = true;
    expect(await rig.pass(phone, ben.id)).toEqual({ code: "unavailable" });
    rig.selfFails = false;
    rig.now += 10_000;
    given(await rig.pass(phone, ben.id));
    rig.selfFails = true;
    rig.now += 600_001;
    expect(given(await rig.pass(phone, ben.id)).can).toBe("send");
    expect(rig.asks).toHaveLength(3);
  });

  own("is refused by a backend that doesn't say who the contacts are, and nobody is taken for none by it", async (rig) => {
    const [phone, ben] = [rig.device(), rig.contact()];
    rig.self.contacts = undefined;
    expect(await rig.pass(phone, ben.id)).toEqual({ code: "unavailable" });
    await rig.asked(ben).catch(() => undefined);
    rig.now += 10_000;
    await rig.asked(ben);
    expect(rig.row(ben).hidden).toBe(false);
  });

  for (const [fact, set] of [
    ["is restricted", (rig: OwnRig) => void Object.assign(rig.self, { restricted: true })],
    ["hasn't accepted the terms", (rig: OwnRig) => void Object.assign(rig.self, { terms: false })],
  ] as const) {
    own(`only reads when the person ${fact}`, async (rig) => {
      const [phone, ben] = [rig.device(), await rig.chatted()];
      set(rig);
      rig.now += 600_001;
      expect(given(await rig.pass(phone, ben.id)).can).toBe("read");
    });
  }

  own("sends for a person whose Sylo lives on their computer, from its relay, for a chat new to the list too (from 1.6)", async (rig) => {
    const [phone, ben, cleo] = [rig.device(), await rig.chatted(), rig.contact()];
    movedHome(rig);
    rig.now += 600_001;
    expect(given(await rig.pass(phone, ben.id)).can).toBe("send");
    expect(given(await rig.pass(phone, cleo.id))).toMatchObject({ chat: cleo.chat, can: "send" });
    expect(rig.chat(cleo.chat).passes).toMatchObject([{ kind: "send", device: phone }]);
  });

  own("is refused for a new chat past 10000 rows, and given for those in the list", async (rig) => {
    const [phone, ben, cleo] = [rig.device(), await rig.chatted(), rig.contact()];
    rig.now += 10_001;
    fillList(rig);
    expect(await rig.pass(phone, cleo.id)).toEqual({ code: "too_many_chats" });
    expect(given(await rig.pass(phone, ben.id)).can).toBe("send");
    // An ask of the chat's object still makes its row: only somebody the person linked with can cause one.
    await rig.asked(cleo);
    expect(given(await rig.pass(phone, cleo.id)).can).toBe("send");
  });

  own("isn't given when the chat didn't take it", async (rig) => {
    const [phone, ben] = [rig.device(), rig.contact()];
    rig.chat(ben.chat).answer = "fails";
    expect(await rig.pass(phone, ben.id)).toEqual({ code: "unavailable" });
    rig.chat(ben.chat).answer = { ok: false, code: "gone" };
    expect(await rig.pass(phone, ben.id)).toEqual({ code: "unavailable" });
  });

  own("isn't given to a device that was locked out while the chat took it, and is ended there", async (rig) => {
    const [phone, ben] = [rig.device(), await rig.chatted()];
    const chat = rig.chat(ben.chat);
    chat.meanwhile = (what) => (what === "pass" ? rig.head({ devices: [] }) : undefined);
    expect(await rig.pass(phone, ben.id)).toEqual({ code: "unauthenticated" });
    await rig.settled();
    expect(chat.passes).toHaveLength(1);
    expect(chat.ended.at(-1)).toBe(phone);
  });

  own("that sends isn't given once the contact was removed while the chat took it: the one that reads is", async (rig) => {
    const [phone, ben] = [rig.device(), await rig.chatted()];
    const chat = rig.chat(ben.chat);
    chat.meanwhile = (what) => {
      if (what === "pass") {
        chat.meanwhile = undefined;
        rig.own.changed({ list: "contacts", op: "remove", account: ben.id, forget: false });
      }
    };
    expect(given(await rig.pass(phone, ben.id)).can).toBe("read");
    expect(chat.passes.map(({ kind }) => kind)).toEqual(["send", "read"]);
    await rig.settled();
    // The end of the first is told once more after the chat took it, and before the second is placed, which it can't have ended so.
    expect(chat.heard).toEqual(["pass", "end", "end", "pass"]);
  });

  /** The words about a pass a chat heard, in order. */
  const ofPasses = (rig: OwnRig, ben: Contact): string[] => rig.chat(ben.chat).heard.filter((what) => what === "pass" || what === "end");

  for (const [name, arrange] of [
    [
      "while the backend is asked",
      (rig: OwnRig) => {
        rig.now += 600_001;
        rig.selfMeanwhile = () => {
          rig.selfMeanwhile = undefined;
          rig.head({ rotations: 1 });
        };
      },
    ],
    [
      "while the end of the one before is told",
      async (rig: OwnRig, phone: string, ben: Contact) => {
        const chat = rig.chat(ben.chat);
        given(await rig.pass(phone, ben.id));
        chat.answer = "fails";
        rig.head({ devices: [] });
        await rig.settled();
        rig.head({ devices: [phone] });
        chat.answer = { ok: true };
        chat.meanwhile = () => {
          chat.meanwhile = undefined;
          rig.head({ rotations: 1 });
        };
      },
    ],
    [
      "while its hash is made",
      (rig: OwnRig) => {
        const { digest } = crypto.subtle;
        vi.spyOn(crypto.subtle, "digest").mockImplementationOnce((...made) => {
          rig.head({ rotations: 1 });
          return digest.apply(crypto.subtle, made);
        });
      },
    ],
    [
      "while the chat takes it",
      (rig: OwnRig, _phone: string, ben: Contact) => {
        const chat = rig.chat(ben.chat);
        chat.meanwhile = (what) => {
          if (what === "pass") {
            chat.meanwhile = undefined;
            rig.head({ rotations: 1 });
          }
        };
      },
    ],
  ] as const) {
    own(`isn't given once a lock-out is pinned ${name}, though the device is still listed, and a proof made since gets one`, async (rig) => {
      const [phone, ben] = [rig.device(), await rig.chatted()];
      await arrange(rig, phone, ben);
      const before = ofPasses(rig, ben).length;
      expect(await rig.pass(phone, ben.id)).toEqual({ code: "unauthenticated" });
      expect(rig.chain?.rotations).toBe(1);
      await rig.settled();
      // It may have been placed, and then it was ended there after that. None was made in its place.
      const heard = ofPasses(rig, ben).slice(before);
      expect(heard.filter((what) => what === "pass").length).toBeLessThanOrEqual(1);
      expect(heard.at(-1)).toBe("end");
      expect(rig.storage.sql.exec("SELECT * FROM own_chat_passes").toArray()).toEqual([]);
      expect(given(await rig.pass(phone, ben.id)).can).toBe("send");
    });
  }

  /** The account is locked out while the backend is asked. */
  const turnsMeanwhile = (rig: OwnRig): void => {
    rig.selfMeanwhile = () => {
      rig.selfMeanwhile = undefined;
      rig.head({ rotations: 1 });
    };
  };
  for (const [code, why, arrange] of [
    [
      "no_contact",
      "the two aren't linked",
      (rig: OwnRig) => {
        turnsMeanwhile(rig);
        return rig.contact(false);
      },
    ],
    [
      "too_many_chats",
      "the list is full",
      async (rig: OwnRig) => {
        await rig.chatted();
        fillList(rig);
        rig.now += 600_001;
        turnsMeanwhile(rig);
        return rig.contact();
      },
    ],
    [
      "unavailable",
      "the backend is out of reach",
      (rig: OwnRig) => {
        rig.selfFails = true;
        turnsMeanwhile(rig);
        return rig.contact();
      },
    ],
    [
      "unavailable",
      "the chat didn't take it",
      (rig: OwnRig) => {
        const ben = rig.contact();
        const chat = rig.chat(ben.chat);
        chat.answer = { ok: false, code: "gone" };
        chat.meanwhile = () => {
          chat.meanwhile = undefined;
          rig.head({ rotations: 1 });
        };
        return ben;
      },
    ],
  ] as const) {
    own(`isn't refused with \`${code}\`, as ${why}, once a lock-out is pinned meanwhile: the old proof is told nothing, and one made since is`, async (rig) => {
      rig.proves = rig.device();
      const { id } = await arrange(rig);
      const said = async (): Promise<unknown> => (await rig.own.fetch(asksFor(rig, "POST", "pass", { with: id }))).json();
      expect(await said()).toEqual({ error: "unauthenticated" });
      expect(rig.chain?.rotations).toBe(1);
      await rig.settled();
      rig.now += 10_001;
      expect(await said()).toEqual({ error: code });
    });
  }

  own("and whatever else a proof opens is refused when a lock-out is pinned right after it was checked", async (rig) => {
    const [phone, ben] = [rig.device(), await rig.chatted()];
    rig.proves = phone;
    const each = (): readonly Request[] => [
      asksFor(rig, "POST", "pass", { with: ben.id }),
      asksFor(rig, "POST", "set", { chat: ben.chat, hidden: true }),
      asksFor(rig, "GET", "list"),
      asksFor(rig, "GET", "live"),
    ];
    for (const request of each()) {
      const { proofUsed } = rig.own;
      const once = vi.spyOn(rig.own, "proofUsed").mockImplementationOnce((nonce) => {
        rig.head({ rotations: (rig.chain?.rotations ?? 0) + 1 });
        return proofUsed.call(rig.own, nonce);
      });
      const refused = await rig.own.fetch(request);
      expect([refused.status, await refused.json()]).toEqual([401, { error: "unauthenticated" }]);
      once.mockRestore();
    }
    expect([rig.row(ben).hidden, rig.sockets.length, rig.chat(ben.chat).passes.length]).toEqual([false, 0, 0]);
    const answers: number[] = [];
    for (const request of each()) {
      answers.push((await rig.own.fetch(request)).status);
    }
    expect(answers).toEqual([200, 200, 200, 101]);
  });

  own("waits for the end of the one before to be told, since a late word would end it as well", async (rig) => {
    const [phone, ben] = [rig.device(), await rig.chatted()];
    const chat = rig.chat(ben.chat);
    given(await rig.pass(phone, ben.id));
    chat.answer = "fails";
    rig.own.changed({ list: "contacts", op: "remove", account: ben.id, forget: true });
    await rig.settled();
    expect(await rig.pass(phone, ben.id)).toEqual({ code: "unavailable" });
    expect(chat.passes).toHaveLength(1);
    chat.answer = { ok: true };
    expect(given(await rig.pass(phone, ben.id)).can).toBe("read");
    expect(chat.ended).toEqual([phone]);
  });

  own("counts 600 asks in an hour, and says when there is room", async (rig) => {
    rig.own.proofUsed(random(16));
    for (let ask = 0; ask < 600; ask += 1) {
      expect(rig.own.passAsked()).toBeUndefined();
      rig.now += 1000;
    }
    expect(rig.own.passAsked()).toBe(3_600_000 - 600_000);
    rig.now += 3_000_000;
    expect(rig.own.passAsked()).toBeUndefined();
    expect(rig.own.passAsked()).toBe(1000);
  });
});

describe("the end of a pass (rule 8)", () => {
  const passes = async (rig: OwnRig): Promise<{ phone: string; tablet: string; ben: Contact }> => {
    const [phone, tablet, ben] = [rig.device(), rig.device(), await rig.chatted()];
    for (const device of [phone, tablet]) {
      given(await rig.pass(device, ben.id));
    }
    return { phone, tablet, ben };
  };

  own("is told for a device the newest head doesn't list, and for no other", async (rig) => {
    const { phone, tablet, ben } = await passes(rig);
    rig.head({ devices: [phone] });
    await rig.settled();
    expect(rig.chat(ben.chat).ended).toEqual([tablet]);
  });

  own("is told for every device after a lock-out", async (rig) => {
    const { phone, tablet, ben } = await passes(rig);
    rig.head({ rotations: 1 });
    await rig.settled();
    expect(rig.chat(ben.chat).ended.toSorted()).toEqual([phone, tablet].toSorted());
  });

  for (const [name, ends] of [
    ["the contact is removed", (rig: OwnRig, ben: Contact) => rig.own.changed({ list: "contacts", op: "remove", account: ben.id, forget: false })],
    ["the contact is forgotten", (rig: OwnRig, ben: Contact) => rig.own.changed({ list: "contacts", op: "remove", account: ben.id, forget: true })],
    ["the other person is blocked", (rig: OwnRig, ben: Contact) => rig.own.changed({ list: "blocked", op: "add", account: ben.id, forget: false })],
    [
      "a restriction is read",
      // By an answer that came for something else: the passes would have ended by themselves before the next one is due.
      async (rig: OwnRig, ben: Contact) => {
        rig.self.restricted = true;
        rig.now += 11_000;
        await rig.asked(ben, true);
      },
    ],
  ] as const) {
    own(`is told for the passes that send, once ${name}`, async (rig) => {
      const { phone, tablet, ben } = await passes(rig);
      await ends(rig, ben);
      await rig.settled();
      expect(rig.chat(ben.chat).ended.toSorted()).toEqual([phone, tablet].toSorted());
      given(await rig.pass(phone, ben.id));
      rig.own.changed({ list: "contacts", op: "remove", account: ben.id, forget: true });
      await rig.settled();
      // One that reads stands.
      expect(rig.chat(ben.chat).ended).toHaveLength(2);
    });
  }

  own("is told for none when the Sylo moves to the person's computer and back, its object becoming the relay and the cloud's again (from 1.6)", async (rig) => {
    const { phone, tablet, ben } = await passes(rig);
    movedHome(rig);
    await rig.settled();
    expect(given(await rig.pass(phone, ben.id)).can).toBe("send");
    rig.head({ home: null });
    rig.restart(false);
    await rig.settled();
    expect(given(await rig.pass(tablet, ben.id)).can).toBe("send");
    expect(rig.chat(ben.chat).ended).toEqual([]);
  });

  own("is told again after 1 s and at growing gaps, over a restart, until the chat answers", async (rig) => {
    const { phone, ben } = await passes(rig);
    const chat = rig.chat(ben.chat);
    chat.answer = "fails";
    rig.head({ devices: [phone] });
    await rig.settled();
    const calls = chat.calls;
    expect([await rig.alarm(), await rig.alarm()]).toEqual([1000, 2000]);
    rig.restart();
    expect([await rig.alarm(), await rig.alarm()]).toEqual([4000, 8000]);
    expect(chat.calls).toBe(calls + 4);
    chat.answer = { ok: true };
    expect(await rig.alarm()).toBe(16_000);
    expect(chat.ended).toHaveLength(1);
    expect(rig.own.due()).toBeUndefined();
  });

  own("is told no more once the pass has ended by itself", async (rig) => {
    const { phone, ben } = await passes(rig);
    rig.chat(ben.chat).answer = "fails";
    rig.head({ devices: [phone] });
    await rig.settled();
    rig.passesEnd();
    await rig.own.run();
    const { calls } = rig.chat(ben.chat);
    await rig.own.run();
    expect(rig.chat(ben.chat).calls).toBe(calls);
    expect(rig.own.due()).toBeUndefined();
  });

  own("isn't taken for told when another pass was placed while the word was out", async (rig) => {
    const { phone, tablet, ben } = await passes(rig);
    const chat = rig.chat(ben.chat);
    let again = true;
    chat.meanwhile = (what) => {
      if (what === "end" && again) {
        again = false;
        // The object put a pass of the same device there meanwhile, and ended that as well.
        rig.storage.sql.exec("UPDATE own_chat_ends SET times = times + 1, due = 0 WHERE device = ?", tablet);
      }
    };
    rig.head({ devices: [phone] });
    await rig.settled();
    expect(chat.ended).toEqual([tablet, tablet]);
  });
});

describe("a web device's pass (rules 6 and 8, from 1.7)", () => {
  own("is given as a full device's is, and ends at its entry's `until` where that comes first", async (rig) => {
    const ben = rig.contact();
    const browser = rig.webDevice(rig.now + 120_000);
    const pass = given(await rig.pass(browser, ben.id));
    expect(pass).toMatchObject({ chat: ben.chat, can: "send", until: rig.now + 120_000 });
    expect(rig.chat(ben.chat).passes[0]).toMatchObject({ device: browser, kind: "send", until: rig.now + 120_000 });
    // An entry with a month left: the 600000 ms come first.
    const laptop = rig.webDevice();
    expect(given(await rig.pass(laptop, ben.id)).until).toBe(rig.now + 600_000);
  });

  for (const [name, gone] of [
    ["past its entry's `until`", (rig: OwnRig, browser: string) => rig.web.set(browser, rig.now)],
    ["once its retire is recorded", (rig: OwnRig, browser: string) => rig.retiredDevices.add(browser)],
  ] as const) {
    own(`is refused, as each of the four routes is, ${name}: its keys are no known keys`, async (rig) => {
      const [ben, browser] = [await rig.chatted(), rig.webDevice()];
      rig.proves = browser;
      const each = (): readonly Request[] => [
        asksFor(rig, "POST", "pass", { with: ben.id }),
        asksFor(rig, "POST", "set", { chat: ben.chat, hidden: true }),
        asksFor(rig, "POST", "set", { fresh: true }),
        asksFor(rig, "GET", "list"),
        asksFor(rig, "GET", "live"),
      ];
      for (const request of each()) {
        expect((await rig.own.fetch(request)).status).toBeLessThan(400);
      }
      gone(rig, browser);
      for (const request of each()) {
        expect(await (await rig.own.fetch(request)).json()).toEqual({ error: "unauthenticated", detail: "unknown_key" });
      }
    });
  }

  own("ends at once when its retire is recorded, told to each chat it was given for, and nobody else's", async (rig) => {
    const [phone, browser, ben, cleo] = [rig.device(), rig.webDevice(), await rig.chatted(), await rig.chatted()];
    for (const other of [ben, cleo]) {
      given(await rig.pass(phone, other.id));
      given(await rig.pass(browser, other.id));
    }
    rig.own.live(browser, false);
    rig.own.live(phone, false);
    rig.retire(browser);
    await rig.settled();
    expect([rig.chat(ben.chat).ended, rig.chat(cleo.chat).ended]).toEqual([[browser], [browser]]);
    // Its list socket closes with it, and the phone's stays.
    expect(rig.own.standing(browser)).toBe(false);
    expect(rig.sockets.filter(({ socket }) => socket.readyState === WebSocket.OPEN).map(({ tags }) => tags.at(-1))).toEqual([`chats:${phone}`]);
    expect(rig.own.standing(phone)).toBe(true);
    expect((await rig.pass(browser, ben.id)) as PassRefused).toEqual({ code: "unauthenticated" });
  });

  own("has its list socket closed at its entry's `until` by the alarm, with nothing else to look, and a full device's stays", async (rig) => {
    const until = rig.now + 300_000;
    const [phone, browser] = [rig.device(), rig.webDevice(until)];
    await rig.chatted();
    rig.own.live(phone, false);
    expect(rig.own.due()).toBeUndefined();
    rig.own.live(browser, false);
    expect(rig.own.due()).toBe(until);
    const open = () => rig.sockets.filter(({ socket }) => socket.readyState === WebSocket.OPEN).map(({ tags }) => tags.at(-1));
    rig.now = until - 1;
    await rig.own.run();
    expect(open()).toEqual([`chats:${phone}`, `chats:${browser}`]);
    rig.now = until;
    await rig.own.run();
    expect(open()).toEqual([`chats:${phone}`]);
    expect(rig.own.due()).toBeUndefined();
  });

  own("ends when a newer head moves its entry's `until` before the pass's end, and stands when it moves it later", async (rig) => {
    const [browser, ben] = [rig.webDevice(rig.now + 300_000), await rig.chatted()];
    given(await rig.pass(browser, ben.id));
    rig.web.set(browser, rig.now + 3_600_000);
    rig.head({});
    await rig.settled();
    expect(rig.chat(ben.chat).ended).toEqual([]);
    rig.web.set(browser, rig.now + 60_000);
    rig.head({});
    await rig.settled();
    expect(rig.chat(ben.chat).ended).toEqual([browser]);
  });
});

describe("what every chat is told (rules 15 and 17)", () => {
  own("of a lock-out: the count at once, and the statement once the backend has it, the hidden ones too", async (rig) => {
    const [ben, cleo] = [await rig.chatted(), await rig.chatted(false)];
    expect(rig.row(cleo).hidden).toBe(true);
    const old = rig.self.tip;
    let answer = (): void => undefined;
    rig.selfMeanwhile = () =>
      new Promise<void>((resolve) => {
        answer = resolve;
      });
    rig.self.tip = { n: 1, id: random(32) };
    rig.head({ rotations: 1 });
    await Promise.resolve();
    await expect.poll(() => rig.chat(ben.chat).lines).toEqual([{ account: rig.id, rotations: 1 }]);
    expect(rig.chat(cleo.chat).lines).toEqual([{ account: rig.id, rotations: 1 }]);
    rig.selfMeanwhile = undefined;
    answer();
    await rig.settled();
    for (const each of [ben, cleo]) {
      expect(rig.chat(each.chat).lines.at(-1)).toEqual({ account: rig.id, rotations: 1, first: rig.self.first, tip: rig.self.tip });
    }
    expect(rig.self.tip).not.toEqual(old);
  });

  own("never holds a statement that was asked for before the lock-out", async (rig) => {
    const ben = await rig.chatted();
    rig.now += 10_001;
    let answer = (): void => undefined;
    rig.selfMeanwhile = () =>
      new Promise<void>((resolve) => {
        answer = resolve;
      });
    const asked = rig.asked(ben, true);
    await expect.poll(() => rig.asks).toHaveLength(2);
    // The lock-out is pinned while the answer of before it is on its way.
    rig.self.tip = { n: 1, id: random(32) };
    rig.head({ rotations: 1 });
    rig.selfMeanwhile = undefined;
    answer();
    await asked.catch(() => undefined);
    await rig.settled();
    while (rig.own.due() !== undefined) {
      await rig.alarm();
    }
    for (const line of rig.chat(ben.chat).lines) {
      expect(line.tip === undefined || line.tip.id === rig.self.tip.id || b64u(line.tip.id) === b64u(rig.self.tip.id)).toBe(true);
    }
    expect(rig.chat(ben.chat).lines.at(-1)?.tip?.n).toBe(1);
  });

  own("is asked for at growing gaps while the backend is out of reach, over a restart", async (rig) => {
    const ben = await rig.chatted();
    rig.selfFails = true;
    rig.head({ rotations: 1 });
    await rig.settled();
    expect(rig.chat(ben.chat).lines).toHaveLength(1);
    expect(await rig.alarm()).toBe(1000);
    rig.restart();
    expect(await rig.alarm()).toBe(2000);
    rig.selfFails = false;
    rig.self.tip = { n: 1, id: random(32) };
    expect(await rig.alarm()).toBe(4000);
    expect(rig.chat(ben.chat).lines.at(-1)?.tip?.n).toBe(1);
    expect(rig.own.due()).toBeUndefined();
  });

  own("of no pause when the Sylo moves to the person's computer or back: no chat is told anything (from 1.6)", async (rig) => {
    const [ben, cleo] = [await rig.chatted(), await rig.chatted()];
    movedHome(rig);
    rig.head({ home: null });
    await rig.settled();
    expect([rig.chat(ben.chat).calls, rig.chat(cleo.chat).calls, rig.own.due()]).toEqual([0, 0, undefined]);
  });

  own("of the lift of a pause set before 1.6, the first time the object looks at its chain as it starts, each chat until it answers", async (rig) => {
    const [ben, cleo] = [await rig.chatted(), await rig.chatted()];
    pausedBefore(rig, 9);
    rig.chat(ben.chat).answer = "fails";
    // The relay of 1.54 that set it starts again as one of 1.6, with no head pinned since: the lift has the next number it never gave.
    rig.restart(true);
    await rig.settled();
    expect(rig.chat(cleo.chat).pauses).toEqual([{ paused: false, head: 10 }]);
    rig.chat(ben.chat).answer = { ok: true };
    await rig.alarm();
    expect(rig.chat(ben.chat).pauses).toEqual([{ paused: false, head: 10 }]);
    expect(await rig.asked(ben)).toMatchObject({ paused: false, head: 10 });
    expect(rig.own.due()).toBeUndefined();
  });

  own("of the lift of a pause set before 1.6, when the first look at the chain is a chat's ask, or a head it pins with a higher number", async (rig) => {
    const [ben, cleo] = [await rig.chatted(), await rig.chatted()];
    pausedBefore(rig, 2);
    expect(await rig.asked(ben)).toMatchObject({ paused: false, head: 3 });
    await rig.settled();
    expect(rig.chat(cleo.chat).pauses).toEqual([{ paused: false, head: 3 }]);
    pausedBefore(rig, 2);
    rig.head({});
    await rig.settled();
    expect(rig.chat(cleo.chat).pauses.at(-1)).toEqual({ paused: false, head: 4 });
  });

  own("of nothing, for a head that changes neither", async (rig) => {
    const ben = await rig.chatted();
    rig.head({});
    await rig.settled();
    expect(rig.chat(ben.chat).calls).toBe(0);
    expect(await rig.asked(ben)).toMatchObject({ paused: false, head: 4 });
  });

  own("by a head the object pinned as it ended, which names a home, and lifts an old pause", async (rig) => {
    const ben = await rig.chatted();
    pausedBefore(rig, 3);
    rig.chain = { seq: 4, home: HOME, rotations: 0, devices: [] };
    rig.restart(true);
    await rig.alarm();
    expect(rig.chat(ben.chat).pauses).toEqual([{ paused: false, head: 4 }]);
  });

  own("in a chain that gave way to another with a lower number, by a number no chat had", async (rig) => {
    const ben = await rig.chatted();
    pausedBefore(rig, 4);
    rig.chain = { seq: 2, home: null, rotations: 1, devices: [] };
    rig.own.pinned();
    await rig.settled();
    expect(rig.chat(ben.chat).pauses.at(-1)).toEqual({ paused: false, head: 5 });
    expect(await rig.asked(ben)).toMatchObject({ paused: false, head: 5 });
  });

  own("with no lock held: a chat that asks while it is told is answered", async (rig) => {
    const ben = await rig.chatted();
    const said: unknown[] = [];
    rig.chat(ben.chat).meanwhile = async () => said.push(await rig.asked(ben));
    pausedBefore(rig, 3);
    rig.head({});
    given(await rig.pass(rig.device(), ben.id));
    await rig.settled();
    expect(said.length).toBeGreaterThanOrEqual(2);
  });
});

describe("the rows (rules 25, 29 and 30)", () => {
  own("move with a bell and with the person's own message, and a bell told again changes nothing", async (rig) => {
    const ben = await rig.chatted();
    await rig.rings(ben, 3, 2);
    expect(rig.row(ben)).toMatchObject({ newest: { seq: 3, at: rig.now, mine: false }, unread: 2 });
    const { rev } = rig.row(ben);
    await rig.rings(ben, 3, 2);
    await rig.rings(ben, 2, 1);
    expect(rig.row(ben).rev).toBe(rev);
    await rig.own.chatSent({ chat: ben.chat, account: rig.id, seq: 4, at: rig.now + 5 });
    expect(rig.row(ben)).toMatchObject({ newest: { seq: 4, at: rig.now + 5, mine: true }, unread: 2 });
    // The person's own message is newer than the other's, whose bell came later.
    await rig.own.chatSent({ chat: ben.chat, account: rig.id, seq: 6, at: rig.now + 9 });
    await rig.rings(ben, 5, 3);
    expect(rig.row(ben)).toMatchObject({ newest: { seq: 6, mine: true }, unread: 3 });
  });

  own("keep the newest read mark, which only moves up", async (rig) => {
    const ben = await rig.chatted();
    await rig.rings(ben, 5, 5);
    expect(await rig.own.set({ chat: ben.chat, read: 3, count: 3 })).toMatchObject({ read: 3, unread: 2 });
    expect(await rig.own.set({ chat: ben.chat, read: 2, count: 2 })).toMatchObject({ read: 3, unread: 2 });
    expect(await rig.own.set({ chat: ben.chat, read: 5, count: 5 })).toMatchObject({ read: 5, unread: 0 });
    expect(await rig.own.set({ chat: rig.contact().chat, read: 1, count: 1 })).toBe("not_found");
  });

  own("come newest first, 200 a page, each with the place where the next one starts", async (rig) => {
    await rig.chatted();
    rig.storage.sql.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 450)
        INSERT INTO own_chats (chat, other, rev, at, line, pause) SELECT 'd.' || substr('0000000000000000000000000000000000000000000' || i, -43), 'o' || i, i + 10, i / 3, 9, 9 FROM n`,
    );
    const first = rig.own.list(undefined);
    const second = rig.own.list(first?.next);
    const third = rig.own.list(second?.next);
    expect([first, second, third].map((page) => page?.chats.length)).toEqual([200, 200, 51]);
    expect(third?.next).toBeUndefined();
    const chats = [first, second, third].flatMap((page) => page?.chats ?? []);
    expect(new Set(chats.map(({ chat }) => chat)).size).toBe(451);
    for (const cursor of ["", "x", "1.d.short", "1", `-1.${chats[0]?.chat}`]) {
      expect(rig.own.list(cursor)).toBeUndefined();
    }
  });

  own("show the person's one mute of an account, wherever it is changed", async (rig) => {
    const ben = await rig.chatted();
    expect(await rig.own.set({ chat: ben.chat, muted: true })).toMatchObject({ muted: true });
    expect(rig.muted.has(ben.id)).toBe(true);
    const { rev } = rig.row(ben);
    rig.muted.delete(ben.id);
    rig.own.changed({ list: "muted", op: "remove", account: ben.id, forget: false });
    expect(rig.row(ben)).toMatchObject({ muted: false });
    expect(rig.row(ben).rev).toBeGreaterThan(rev);
  });

  own("say that the other person's account is gone, for good", async (rig) => {
    const ben = await rig.chatted();
    await rig.own.chatOtherGone({ chat: ben.chat, account: rig.id, other: ben.id });
    const { rev } = rig.row(ben);
    await rig.own.chatOtherGone({ chat: ben.chat, account: rig.id, other: ben.id });
    expect(rig.row(ben)).toMatchObject({ gone: true, rev });
  });

  for (const [name, list, op] of [
    ["removed", "contacts", "remove"],
    ["blocked", "blocked", "add"],
  ] as const) {
    own(`leave the list with a contact who is ${name}, and come back with a link made since: what came meanwhile is a span, read by nobody`, async (rig) => {
      const ben = await rig.chatted();
      await rig.rings(ben, 2, 2);
      rig.own.changed({ list, op, account: ben.id, forget: false });
      rig.self.contacts = [];
      rig.self.blocks = list === "blocked" ? [ben.id] : [];
      expect(rig.row(ben)).toMatchObject({ hidden: true, unread: 2 });
      await rig.rings(ben, 6, 6);
      expect(rig.row(ben)).toMatchObject({ hidden: true, unread: 2 });
      rig.now += 61_000;
      await rig.asked(ben, true);
      await rig.settled();
      // They link again: the device lifts its block and adds the contact, and the backend names them.
      if (list === "blocked") {
        rig.own.changed({ list, op: "remove", account: ben.id, forget: false });
      }
      rig.self.contacts = [ben.id];
      rig.self.blocks = [];
      rig.own.changed({ list: "contacts", op: "add", account: ben.id, forget: false });
      await rig.settled();
      while (rig.own.due() !== undefined) {
        await rig.alarm();
      }
      expect(rig.row(ben)).toMatchObject({ hidden: false, unread: 2, spans: [[2, 6]] });
      await rig.rings(ben, 7, 7);
      expect(rig.row(ben).unread).toBe(3);
      expect(await rig.own.set({ chat: ben.chat, read: 7, count: 7 })).toMatchObject({ unread: 0 });
    });
  }

  own("stay when the contact is forgotten, and stay out when an old answer of the backend's still names them", async (rig) => {
    const [ben, cleo] = [await rig.chatted(), await rig.chatted()];
    rig.own.changed({ list: "contacts", op: "remove", account: ben.id, forget: true });
    rig.own.changed({ list: "contacts", op: "remove", account: cleo.id, forget: false });
    await rig.settled();
    // The backend hasn't heard of either yet.
    rig.now += 10_001;
    await rig.asked(ben, true);
    expect([rig.row(ben).hidden, rig.row(cleo).hidden]).toEqual([false, true]);
    expect(given(await rig.pass(rig.device(), cleo.id)).can).toBe("read");
  });

  for (const [name, list, ends, undoes] of [
    ["block is lifted", "blocked", "add", "remove"],
    ["removal is followed by an `add`", "contacts", "remove", "add"],
  ] as const) {
    own(`don't send again once a ${name} by an answer from before it, which names the contact still`, async (rig) => {
      const [phone, ben] = [rig.device(), await rig.chatted()];
      const change = (op: "add" | "remove") => rig.own.changed({ list, op, account: ben.id, forget: false });
      expect(given(await rig.pass(phone, ben.id)).can).toBe("send");
      rig.now += 10_001;
      // One answer is here, and one more was asked for in the same moment, before any of it, and is on its way.
      let answer = (): void => undefined;
      rig.selfMeanwhile = () =>
        new Promise<void>((resolve) => {
          answer = resolve;
        });
      const again = rig.asked(ben, true);
      await expect.poll(() => rig.asks).toHaveLength(2);
      rig.selfMeanwhile = undefined;
      change(ends);
      change(undoes);
      // And a device that connects hands the contact over once more.
      rig.own.changed({ list: "contacts", op: "add", account: ben.id, forget: false });
      answer();
      await again;
      expect(given(await rig.pass(phone, ben.id)).can).toBe("read");
      expect([rig.asks.length, rig.row(ben).hidden]).toEqual([2, true]);
      // One asked for since knows: here they linked anew.
      rig.now += 10_001;
      expect(given(await rig.pass(phone, ben.id)).can).toBe("send");
      expect([rig.asks.length, rig.row(ben).hidden]).toEqual([3, false]);
    });
  }

  own("start off the list when the chat first asks after a block was lifted, by an answer from before it", async (rig) => {
    given(await rig.pass(rig.device(), rig.contact().id));
    const ben = rig.contact();
    rig.now += 10_001;
    await rig.asked(rig.contact(), true);
    rig.own.changed({ list: "blocked", op: "add", account: ben.id, forget: false });
    rig.own.changed({ list: "blocked", op: "remove", account: ben.id, forget: false });
    await rig.asked(ben);
    expect(rig.row(ben).hidden).toBe(true);
    await rig.settled();
    await rig.alarm();
    expect(rig.row(ben).hidden).toBe(false);
  });

  own("stay out after a removal for as long as it stands, though a block was made and lifted since", async (rig) => {
    const ben = await rig.chatted();
    const change = (list: "contacts" | "blocked", op: "add" | "remove") => rig.own.changed({ list, op, account: ben.id, forget: false });
    change("contacts", "remove");
    change("blocked", "add");
    change("blocked", "remove");
    // The backend heard of none of it yet.
    rig.now += 10_001;
    await rig.asked(ben, true);
    expect([rig.asks.length, rig.row(ben).hidden]).toEqual([2, true]);
  });

  own("and their passes stay as they are when a device hands a contact over again, or lifts a block there was none of", async (rig) => {
    const [phone, ben] = [rig.device(), await rig.chatted()];
    given(await rig.pass(phone, ben.id));
    rig.now += 1;
    rig.own.changed({ list: "contacts", op: "add", account: ben.id, forget: false });
    rig.own.changed({ list: "blocked", op: "remove", account: ben.id, forget: false });
    await rig.settled();
    expect(given(await rig.pass(phone, ben.id)).can).toBe("send");
    expect([rig.chat(ben.chat).ended, rig.asks.length, rig.row(ben).hidden]).toEqual([[], 1, false]);
  });

  own("aren't put back by a device's `add` alone, which may be another device's old list", async (rig) => {
    const ben = await rig.chatted();
    rig.own.changed({ list: "contacts", op: "remove", account: ben.id, forget: false });
    rig.self.contacts = [];
    rig.now += 61_000;
    rig.own.changed({ list: "contacts", op: "add", account: ben.id, forget: false });
    await rig.settled();
    expect(rig.row(ben).hidden).toBe(true);
  });

  own("go by a block a device made or lifted, whatever the backend's answers say of it for 60000 ms", async (rig) => {
    const ben = await rig.chatted();
    const block = (op: "add" | "remove") => rig.own.changed({ list: "blocked", op, account: ben.id, forget: false });
    block("add");
    // The backend has no block yet, and names the contact.
    rig.now += 59_999;
    await rig.asked(ben, true);
    expect(rig.row(ben).hidden).toBe(true);
    rig.now += 10_001;
    await rig.asked(ben, true);
    expect(rig.row(ben).hidden).toBe(false);
    rig.self.blocks = [ben.id];
    block("add");
    block("remove");
    // And here it still has one that was lifted.
    rig.now += 59_999;
    await rig.asked(ben, true);
    expect(rig.row(ben).hidden).toBe(false);
    rig.now += 10_001;
    await rig.asked(ben, true);
    expect(rig.row(ben).hidden).toBe(true);
  });

  own("a device puts back stay against a removal said before or after, until the contact is added again, and not against a block", async (rig) => {
    const [ben, cleo, dan] = [await rig.chatted(), await rig.chatted(), await rig.chatted()];
    rig.own.changed({ list: "contacts", op: "remove", account: ben.id, forget: false });
    await rig.own.set({ chat: ben.chat, hidden: false });
    await rig.own.set({ chat: cleo.chat, hidden: false });
    rig.own.changed({ list: "contacts", op: "remove", account: cleo.id, forget: false });
    await rig.own.set({ chat: dan.chat, hidden: false });
    rig.own.changed({ list: "blocked", op: "add", account: dan.id, forget: false });
    expect([ben, cleo, dan].map((each) => rig.row(each).hidden)).toEqual([false, false, true]);
    expect(await rig.own.set({ chat: dan.chat, hidden: false })).toMatchObject({ hidden: true });
    rig.own.changed({ list: "contacts", op: "add", account: cleo.id, forget: false });
    rig.own.changed({ list: "contacts", op: "remove", account: cleo.id, forget: false });
    expect(rig.row(cleo).hidden).toBe(true);
  });

  own("a device hides stay hidden, whatever comes, until a device shows them", async (rig) => {
    const ben = await rig.chatted();
    await rig.own.set({ chat: ben.chat, hidden: true });
    await rig.rings(ben, 1);
    expect(rig.row(ben)).toMatchObject({ hidden: true, unread: 1, spans: [] });
    expect(await rig.own.set({ chat: ben.chat, hidden: false })).toMatchObject({ hidden: false, unread: 1 });
  });

  own("go over the list's socket as they change, one for each device, which a lock-out closes", async (rig) => {
    const [phone, tablet, ben] = [rig.device(), rig.device(), await rig.chatted()];
    const frames: string[] = [];
    const closed: string[] = [];
    const opens = (device: string, name: string): void => {
      const socket = rig.own.live(device).webSocket;
      socket?.addEventListener("message", ({ data }) => void frames.push(`${name} ${JSON.parse(String(data)).unread}`));
      socket?.addEventListener("close", ({ code }) => void closed.push(`${name} ${code}`));
      socket?.accept();
    };
    opens(phone, "phone");
    opens(phone, "window");
    opens(tablet, "tablet");
    await expect.poll(() => closed).toEqual(["phone 4002"]);
    await rig.rings(ben, 1);
    await expect.poll(() => frames.toSorted()).toEqual(["tablet 1", "window 1"]);
    rig.head({ devices: [phone] });
    await expect.poll(() => closed).toEqual(["phone 4002", "tablet 4001"]);
    rig.head({ rotations: 1 });
    await expect.poll(() => closed).toEqual(["phone 4002", "tablet 4001", "window 4001"]);
  });

  own("have a socket that the next lock-out closes, when nothing was kept before it but the proof that opened it", async (rig) => {
    const phone = rig.device();
    const closed: number[] = [];
    rig.own.proofUsed(random(16));
    const socket = rig.own.live(phone).webSocket;
    socket?.addEventListener("close", ({ code }) => void closed.push(code));
    socket?.accept();
    rig.head({ rotations: 1 });
    await expect.poll(() => closed).toEqual([4001]);
  });

  own("lost with the storage come back with the next bell, with that one message unread", async (rig) => {
    const ben = rig.contact();
    await rig.rings(ben, 41, 20);
    expect(rig.row(ben)).toMatchObject({ newest: { seq: 41 }, unread: 1, hidden: false });
  });
});

describe("the lists of a Sylo on the person's computer (the home spec, rules 77 and 79)", () => {
  own("hide a contact they no longer name only once the backend names them no more", async (rig) => {
    const [ben, cleo] = [await rig.chatted(), await rig.chatted()];
    rig.now += 10_000;
    // The computer's list was emptied: by a lock-out for one of the two, whom the backend still names, and by a removal for the other.
    rig.self.contacts = [ben.id];
    await rig.own.listsTaken({ missing: [ben.id, cleo.id], blocked: [] });
    expect([rig.row(ben).hidden, rig.row(cleo).hidden]).toEqual([false, false]);
    await rig.settled();
    expect([rig.row(ben).hidden, rig.row(cleo).hidden]).toEqual([false, true]);
  });

  own("hide a contact they block, and keep a mute a device set here meanwhile", async (rig) => {
    rig.restart(true);
    const [ben, cleo] = [await rig.chatted(), await rig.chatted()];
    await rig.own.set({ chat: cleo.chat, muted: true });
    rig.muted.clear();
    await rig.own.listsTaken({ missing: [], blocked: [ben.id] });
    expect(rig.row(ben).hidden).toBe(true);
    expect(rig.row(cleo).muted).toBe(true);
    // Until it is changed at the computer.
    rig.muted.clear();
    rig.own.changed({ list: "muted", op: "remove", account: cleo.id, forget: false });
    await rig.own.listsTaken({ missing: [], blocked: [] });
    expect(rig.row(cleo).muted).toBe(false);
  });
});

describe("a full device's nudge (rule 25)", () => {
  /** The nudge as a device sends it, through the object's own route. */
  async function nudged(rig: OwnRig): Promise<readonly [number, unknown]> {
    rig.proves ??= rig.device();
    const answer = await rig.own.fetch(asksFor(rig, "POST", "set", { fresh: true }));
    return [answer.status, await answer.json()];
  }

  own("has the backend asked once, at once, and names nobody", async (rig) => {
    await rig.chatted();
    rig.now += 10_000;
    const asks = rig.asks.length;
    expect(await nudged(rig)).toEqual([200, {}]);
    await rig.settled();
    expect(rig.asks.slice(asks)).toEqual([rig.now]);
    expect(rig.own.due()).toBeUndefined();
  });

  own("makes one deferred ask of any number within 10000 ms of the last", async (rig) => {
    await rig.chatted();
    rig.now += 10_000;
    const asks = rig.asks.length;
    const first = rig.now;
    await nudged(rig);
    await rig.settled();
    for (let nudge = 0; nudge < 5; nudge += 1) {
      rig.now += 1500;
      expect(await nudged(rig)).toEqual([200, {}]);
      await rig.settled();
    }
    expect(rig.asks.slice(asks)).toEqual([first]);
    expect(rig.own.due()).toBe(first + 10_000);
    await rig.alarm();
    expect(rig.asks.slice(asks)).toEqual([first, first + 10_000]);
    expect(rig.own.due()).toBeUndefined();
  });

  own("asks again after an ask that was out when it came, which may not know of the block", async (rig) => {
    await rig.chatted();
    rig.now += 10_000;
    const asks = rig.asks.length;
    // It comes once the ask is on its way.
    rig.selfMeanwhile = async () => {
      rig.selfMeanwhile = undefined;
      await Promise.resolve();
      rig.own.fresh();
    };
    rig.own.fresh();
    await rig.settled();
    expect(rig.asks.length - asks).toBe(1);
    expect(await rig.alarm()).toBe(10_000);
    expect(rig.asks.length - asks).toBe(2);
  });

  own("changes nothing else: no row, no chat told, no pass, no alert", async (rig) => {
    const ben = await rig.chatted();
    await rig.rings(ben, 1);
    rig.now += 10_000;
    const [rows, calls, asks] = [rig.rows(), rig.chat(ben.chat).calls, rig.asks.length];
    expect(await nudged(rig)).toEqual([200, {}]);
    await rig.settled();
    expect(rig.asks.length).toBe(asks + 1);
    expect([rig.rows(), rig.chat(ben.chat).calls, rig.alerts.length, rig.sockets.length]).toEqual([rows, calls, 1, 0]);
  });

  own("is refused when it says anything else", async (rig) => {
    const ben = await rig.chatted();
    rig.proves = rig.device();
    for (const body of [{ fresh: false }, { fresh: true, chat: ben.chat }, { fresh: "true" }, { fresh: true, with: ben.id }]) {
      const answer = await rig.own.fetch(asksFor(rig, "POST", "set", body));
      expect([answer.status, await answer.json()]).toEqual([400, { error: "invalid_request" }]);
    }
  });

  own("after a block the backend took, leaves the next bell from the blocked sender unrung", async (rig) => {
    const ben = await rig.chatted();
    await rig.rings(ben, 1);
    expect(rig.alerts).toHaveLength(1);
    // Blocked on a phone that couldn't tell the computer: only the backend knows.
    rig.self.blocks = [ben.id];
    rig.self.contacts = [];
    rig.now += 10_000;
    await nudged(rig);
    await rig.settled();
    await rig.rings(ben, 2);
    expect(rig.alerts).toHaveLength(1);
    expect(rig.row(ben).hidden).toBe(true);
  });

  own("is the same in a relay of a Sylo on the person's computer", async (rig) => {
    rig.restart(true);
    rig.head({ home: HOME });
    const ben = await rig.chatted();
    rig.self.blocks = [ben.id];
    rig.self.contacts = [];
    rig.now += 10_000;
    const asks = rig.asks.length;
    expect(await nudged(rig)).toEqual([200, {}]);
    await rig.settled();
    expect(rig.asks.slice(asks)).toEqual([rig.now]);
    expect(rig.row(ben).hidden).toBe(true);
    for (let nudge = 0; nudge < 3; nudge += 1) {
      rig.now += 2000;
      await nudged(rig);
      await rig.settled();
    }
    expect(rig.asks.length - asks).toBe(1);
    await rig.alarm();
    expect(rig.asks.length - asks).toBe(2);
  });
});

describe("the alert (rule 32)", () => {
  own("is asked for once the bell was answered: a backend that takes its time shows the chat nothing", async (rig) => {
    const ben = await rig.chatted();
    let answer: () => void = () => undefined;
    rig.alertHeld = new Promise((resolve) => {
      answer = resolve;
    });
    await rig.own.chatRings(rig.bell(ben, 1));
    expect(rig.row(ben).newest?.seq).toBe(1);
    answer();
    await rig.settled();
    expect(rig.alerts).toHaveLength(1);
  });

  own("is passed on as it was sealed, one for each bell", async (rig) => {
    const ben = await rig.chatted();
    const bell = rig.bell(ben, 1);
    await rig.own.chatRings(bell);
    await rig.own.chatRings(bell);
    await rig.settled();
    expect(rig.alerts).toEqual([b64u(bell.alert ?? new Uint8Array())]);
  });

  for (const [name, before, changes] of [
    ["muted", (rig: OwnRig, ben: Contact) => rig.own.set({ chat: ben.chat, muted: true }), {}],
    ["hidden", (rig: OwnRig, ben: Contact) => rig.own.set({ chat: ben.chat, hidden: true }), {}],
    ["blocked", (rig: OwnRig, ben: Contact) => rig.own.changed({ list: "blocked", op: "add", account: ben.id, forget: false }), {}],
    ["removed", (rig: OwnRig, ben: Contact) => rig.own.changed({ list: "contacts", op: "remove", account: ben.id, forget: false }), {}],
    ["open on a device", () => undefined, { open: true }],
  ] as const) {
    own(`isn't asked for in a chat that is ${name}, and the bell is answered the same`, async (rig) => {
      const ben = await rig.chatted();
      await before(rig, ben);
      await rig.settled();
      expect(await rig.own.chatRings(rig.bell(ben, 1, 1, changes))).toBeUndefined();
      await rig.settled();
      expect(rig.alerts).toEqual([]);
      expect(rig.row(ben).newest?.seq).toBe(1);
    });

    own(`is asked for by a relay of a Sylo on the person's computer, but in a chat that is ${name} (from 1.6)`, async (rig) => {
      movedHome(rig);
      const [ben, cleo] = [await rig.chatted(), await rig.chatted()];
      // Nothing of the computer has a part: no tunnel is open, and the relay rings as the cloud does.
      await rig.rings(cleo, 1);
      expect(rig.alerts).toHaveLength(1);
      await before(rig, ben);
      await rig.settled();
      expect(await rig.own.chatRings(rig.bell(ben, 1, 1, changes))).toBeUndefined();
      await rig.settled();
      expect(rig.alerts).toHaveLength(1);
      expect(rig.row(ben).newest?.seq).toBe(1);
    });
  }

  own("isn't asked for without one, and the row moves", async (rig) => {
    const ben = await rig.chatted();
    const { alert: _none, ...bell } = rig.bell(ben, 1);
    await rig.own.chatRings(bell);
    await rig.settled();
    expect([rig.alerts.length, rig.row(ben).unread]).toEqual([0, 1]);
  });

  for (const [where, moves] of [
    ["", () => undefined],
    [", in a relay too", movedHome],
  ] as const) {
    own(`comes 120 times in an hour for one sender, and another's come still${where}`, async (rig) => {
      moves(rig);
      const [ben, cleo] = [await rig.chatted(), await rig.chatted()];
      for (let seq = 1; seq <= 125; seq += 1) {
        await rig.rings(ben, seq);
        rig.now += 1000;
      }
      expect(rig.alerts).toHaveLength(120);
      expect(rig.row(ben).unread).toBe(125);
      await rig.rings(cleo, 1);
      expect(rig.alerts).toHaveLength(121);
      rig.now += 3_600_000;
      await rig.rings(ben, 126);
      expect(rig.alerts).toHaveLength(122);
    });
  }

  for (const [where, moves] of [
    ["", () => undefined],
    [", in a relay of a Sylo on the person's computer too", movedHome],
  ] as const) {
    own(`waits for the backend's answer once more when the last is more than 600000 ms old, and a block it took counts${where}`, async (rig) => {
      moves(rig);
      const ben = await rig.chatted();
      await rig.rings(ben, 1);
      expect(rig.alerts).toHaveLength(1);
      // Blocked on a phone that could tell neither the object nor the computer, and sent no nudge: only the backend knows.
      rig.self.blocks = [ben.id];
      rig.self.contacts = [];
      rig.now += 600_001;
      const asks = rig.asks.length;
      await rig.rings(ben, 2);
      expect([rig.asks.length - asks, rig.alerts.length, rig.row(ben).hidden]).toEqual([1, 1, true]);
    });
  }

  own("rings once the backend's fresh answer still names the contact, and asks it no more for 600000 ms", async (rig) => {
    const ben = await rig.chatted();
    rig.now += 600_001;
    const asks = rig.asks.length;
    await rig.rings(ben, 1);
    expect([rig.asks.length - asks, rig.alerts.length]).toEqual([1, 1]);
    rig.now += 300_000;
    await rig.rings(ben, 2);
    expect([rig.asks.length - asks, rig.alerts.length]).toEqual([1, 2]);
  });

  own("drops a held alert that waited more than 660000 ms, as while the backend was out of reach: only a newer one rings", async (rig) => {
    const ben = await rig.chatted();
    rig.now += 600_001;
    rig.selfFails = true;
    await rig.rings(ben, 1);
    expect(rig.alerts).toEqual([]);
    // The backend answers again only past the bound.
    rig.now += 660_001;
    rig.selfFails = false;
    await rig.alarm();
    expect(rig.alerts).toEqual([]);
    expect(rig.logs.filter((line) => line.includes("held_too_long"))).toHaveLength(1);
    await rig.rings(ben, 2);
    expect(rig.alerts).toHaveLength(1);
  });

  for (const [name, before] of [
    ["muted", (rig: OwnRig, ben: Contact) => rig.own.set({ chat: ben.chat, muted: true })],
    ["hidden", (rig: OwnRig, ben: Contact) => rig.own.set({ chat: ben.chat, hidden: true })],
  ] as const) {
    own(`asks the backend nothing for a bell that can never ring, in a chat that is ${name}, however old its last answer`, async (rig) => {
      const ben = await rig.chatted();
      await before(rig, ben);
      await rig.settled();
      rig.now += 600_001;
      const asks = rig.asks.length;
      await rig.rings(ben, 1);
      expect([rig.asks.length - asks, rig.alerts.length]).toEqual([0, 0]);
    });
  }

  own("holds the newest alert in memory while the backend is out of reach, and asks for it once the backend answers", async (rig) => {
    const ben = await rig.chatted();
    rig.now += 600_001;
    rig.selfFails = true;
    await rig.rings(ben, 1);
    const newest = rig.bell(ben, 2);
    await rig.own.chatRings(newest);
    await rig.settled();
    expect(rig.alerts).toEqual([]);
    const tables = rig.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'own_chat%'").toArray();
    const kept = tables.flatMap(({ name }) => rig.storage.sql.exec(`SELECT * FROM ${name}`).toArray());
    expect(JSON.stringify([kept, [...rig.storage.kv.list()]])).not.toContain(b64u(newest.alert ?? new Uint8Array()));
    rig.selfFails = false;
    await rig.alarm();
    expect(rig.alerts).toEqual([b64u(newest.alert ?? new Uint8Array())]);
  });

  own("is asked for again when the backend was out of reach, and not when it refused", async (rig) => {
    const ben = await rig.chatted();
    rig.alertAnswers.push(503, 0);
    await rig.rings(ben, 1);
    expect(rig.alerts).toHaveLength(3);
    rig.alertAnswers.push(400);
    await rig.rings(ben, 2);
    expect(rig.alerts).toHaveLength(4);
  });

  own("of a chat off the list waits for the backend's next answer, and rings when the two linked again", async (rig) => {
    const ben = await rig.chatted(false);
    rig.self.contacts = [ben.id];
    await rig.rings(ben, 1);
    expect([rig.alerts.length, rig.row(ben).hidden]).toEqual([0, true]);
    expect(await rig.alarm()).toBeLessThanOrEqual(600_000);
    expect([rig.alerts.length, rig.row(ben).hidden]).toEqual([1, false]);
  });

  own("costs the backend one ask in 600000 ms for a chat off the list, however much comes there", async (rig) => {
    const ben = await rig.chatted(false);
    const asks = rig.asks.length;
    for (let seq = 1; seq <= 60; seq += 1) {
      await rig.rings(ben, seq);
      rig.now += 10_000;
      const due = rig.own.due();
      if (due !== undefined && due <= rig.now) {
        await rig.alarm();
      }
    }
    expect(rig.asks.length - asks).toBeLessThanOrEqual(1);
    expect(rig.alerts).toEqual([]);
  });
});

describe("an account that is deleted (rule 26)", () => {
  own("is told to every chat it is in, hidden or only just given a pass for, before anything is wiped", async (rig) => {
    const [ben, cleo, dan] = [await rig.chatted(), await rig.chatted(false), rig.contact()];
    rig.now += 10_001;
    given(await rig.pass(rig.device(), dan.id));
    await rig.own.goodbye();
    expect([ben, cleo, dan].map((each) => rig.chat(each.chat).gone)).toEqual([1, 1, 1]);
  });

  own("isn't wiped while a chat doesn't answer, and goes on from there when it is asked again", async (rig) => {
    const [ben, cleo] = [await rig.chatted(), await rig.chatted()];
    rig.chat(ben.chat).answer = "fails";
    await expect(rig.own.goodbye()).rejects.toThrow("1 chats");
    // The object goes on as it was.
    expect(await rig.asked(cleo)).toMatchObject({ gone: false });
    rig.restart();
    rig.chat(ben.chat).answer = { ok: true };
    await rig.own.goodbye();
    expect([rig.chat(ben.chat).gone, rig.chat(cleo.chat).gone]).toEqual([1, 1]);
  });

  own("takes no chat into its list and gives no pass while it goes", async (rig) => {
    const [phone, ben, cleo] = [rig.device(), await rig.chatted(), rig.contact()];
    const during: unknown[] = [];
    rig.now += 10_000;
    rig.chat(ben.chat).meanwhile = async () => {
      during.push(await rig.asked(cleo).catch((error: Error) => error.message));
      during.push(await rig.pass(phone, ben.id));
      during.push(await rig.own.chatRings(rig.bell(ben, 1)));
    };
    await rig.own.goodbye();
    expect(during).toEqual(["the account is being deleted", { code: "unavailable" }, undefined]);
    expect(rig.rows().map(({ newest }) => newest)).toEqual([null]);
  });

  own("costs nothing to a person with no chat", async (rig) => {
    await rig.own.goodbye();
    rig.own.changed({ list: "contacts", op: "add", account: rig.contact().id, forget: false });
    rig.own.changed({ list: "muted", op: "add", account: rig.contact().id, forget: false });
    rig.head({ rotations: 1 });
    rig.restart();
    expect(rig.storage.sql.exec("SELECT name FROM sqlite_master WHERE name LIKE 'own_chat%'").toArray()).toEqual([]);
    expect(rig.asks).toEqual([]);
  });
});

describe("what is kept and logged", () => {
  own("holds no pass, no alert and no word, and the logs name no account and no chat", async (rig) => {
    const [phone, ben] = [rig.device(), await rig.chatted()];
    const pass = given(await rig.pass(phone, ben.id));
    const bell = rig.bell(ben, 1);
    rig.chat(ben.chat).answer = "fails";
    rig.alertAnswers.push(503);
    await rig.own.chatRings(bell);
    rig.head({ rotations: 1, devices: [] });
    await rig.settled();
    const tables = rig.storage.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'own_chat%'").toArray();
    const kept = tables.flatMap(({ name }) => rig.storage.sql.exec(`SELECT * FROM ${name}`).toArray());
    const all = JSON.stringify([kept, [...rig.storage.kv.list()]]);
    for (const secret of [pass.pass, b64u(bell.alert ?? new Uint8Array()), bell.id]) {
      expect(all).not.toContain(secret);
    }
    const logs = rig.logs.join("\n");
    expect(logs).toContain("chats.untold");
    for (const named of [pass.pass, ben.id, ben.chat, rig.id, phone, b64u(bell.alert ?? new Uint8Array())]) {
      expect(logs).not.toContain(named);
    }
  });
});
