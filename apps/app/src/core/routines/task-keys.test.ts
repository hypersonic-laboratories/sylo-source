import type { TaskKeyFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { TaskKeyEvent } from "../chat/store.ts";
import type { CancelSent, Prepared } from "./routine-device.ts";
import { TaskKeysCore } from "./task-keys.ts";

const TASK = "AAECAwQFBgcICQoLDA0ODw";
const INTENT = "i".repeat(43);
const UNTIL = Date.UTC(2026, 11, 4, 12, 0, 0);

const open: TaskKeyFrame = {
  type: "task_key",
  state: "open",
  requestId: "req-1",
  task: TASK,
  run: "run-1",
  scopes: ["core", "conversation", "connectors"],
  days: 31,
};

/** A chat that holds what a test sets and records what the device answered, in order; `say` is the chat hearing a frame, as the store does. */
function fakeChat(titles: Record<string, string> = { "run-1": "Watch the flight price" }, carries = true) {
  const sent: string[] = [];
  const listeners = new Set<(event: TaskKeyEvent) => void>();
  const ended: TaskKeyFrame[] = [];
  let held: ReadonlyMap<string, number> = new Map();
  const chat = {
    getSnapshot: () => ({ runs: Object.entries(titles).map(([runId, title]) => ({ runId, title })) }),
    get endedTaskKeys() {
      return ended;
    },
    get heldTasks() {
      return held;
    },
    onTaskKeys: (listener: (event: TaskKeyEvent) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    sendTaskIntent: (requestId: string, intent: string) => {
      sent.push(`intent ${requestId} ${intent}`);
      return carries;
    },
    declineTaskKey: (requestId: string) => {
      sent.push(`decline ${requestId}`);
    },
  };
  const say = (key: TaskKeyFrame) => {
    if (key.state === "held" && key.run !== undefined && key.until !== undefined) {
      held = new Map([...held, [key.run, key.until]]);
    } else if (key.state === "ended" && key.run !== undefined) {
      held = new Map([...held].filter(([run]) => run !== key.run));
    }
    for (const listener of listeners) {
      listener({ kind: "task_key", key });
    }
  };
  return { chat, sent, say, ended };
}

/** A device that records what it signed, in the order of the chat's sends, and answers as the test says. */
function fakeDevice(sent: string[], answer: Prepared = { ok: true, intent: "dGFzaw", id: INTENT, routine: TASK, deposited: true }) {
  const asked: unknown[] = [];
  const cancels: string[] = [];
  const device = {
    signTask: async (ask: unknown) => {
      asked.push(ask);
      sent.push("signed");
      return answer;
    },
    cancel: async (target: { readonly intent: string }): Promise<CancelSent> => {
      cancels.push(target.intent);
      return "recorded";
    },
  };
  return { device, asked, cancels };
}

const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("a task's own key on this device", () => {
  it("signs the request as it was made, naming the run's title, and sends the intent only once it is signed and its deposit put", async () => {
    const { chat, sent, say } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    const core = new TaskKeysCore(chat, device);
    core.start();
    say(open);
    await settled();
    expect(asked).toEqual([{ task: TASK, scopes: ["core", "conversation", "connectors"], days: 31, title: "Watch the flight price" }]);
    expect(sent).toEqual(["signed", "intent req-1 dGFzaw"]);
  });

  it("signs without a title when the chat does not know the run", async () => {
    const { chat, sent, say } = fakeChat({});
    const { device, asked } = fakeDevice(sent);
    new TaskKeysCore(chat, device).start();
    say(open);
    await settled();
    expect(asked).toEqual([{ task: TASK, scopes: ["core", "conversation", "connectors"], days: 31 }]);
  });

  it("answers a request once, however often it is heard", async () => {
    const { chat, sent, say } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    const core = new TaskKeysCore(chat, device);
    core.start();
    say(open);
    say(open);
    await settled();
    expect(asked).toHaveLength(1);
    expect(sent.filter((line) => line.startsWith("intent"))).toHaveLength(1);
  });

  it("sends the decline when the person cancels the check, when this device cannot make it or has no deposit, and when signing throws", async () => {
    for (const code of ["cancelled", "unavailable", "no_deposit", "no_device"]) {
      const { chat, sent, say } = fakeChat();
      const { device } = fakeDevice(sent, { ok: false, code });
      new TaskKeysCore(chat, device).start();
      say(open);
      await settled();
      expect(sent).toEqual(["signed", "decline req-1"]);
    }
    const { chat, sent, say } = fakeChat();
    new TaskKeysCore(chat, {
      signTask: () => Promise.reject(new Error("the core refused")),
      cancel: async () => "recorded",
    }).start();
    say(open);
    await settled();
    expect(sent).toEqual(["decline req-1"]);
  });

  it("sends nothing for a request another device took while this device's check was open, and cancels the intent it signed", async () => {
    const { chat, sent, say } = fakeChat();
    const cancels: string[] = [];
    let finish: (prepared: Prepared) => void = () => undefined;
    const core = new TaskKeysCore(chat, {
      signTask: () => new Promise<Prepared>((resolve) => (finish = resolve)),
      cancel: async (target) => {
        cancels.push(target.intent);
        return "recorded";
      },
    });
    core.start();
    say(open);
    say({ type: "task_key", state: "closed", requestId: "req-1", code: "taken", intent: "o".repeat(43) });
    finish({ ok: true, intent: "dGFzaw", id: INTENT, routine: TASK, deposited: true });
    await settled();
    expect(sent).toEqual([]);
    expect(cancels).toEqual([INTENT]);
  });

  it("cancels the intent it signed for a request that closed while the sheet was open, whatever the code", async () => {
    for (const code of ["declined", "refused", "ended", "expired"] as const) {
      const { chat, sent, say } = fakeChat();
      const cancels: string[] = [];
      let finish: (prepared: Prepared) => void = () => undefined;
      new TaskKeysCore(chat, {
        signTask: () => new Promise<Prepared>((resolve) => (finish = resolve)),
        cancel: async (target) => {
          cancels.push(target.intent);
          return "recorded";
        },
      }).start();
      say(open);
      say({ type: "task_key", state: "closed", requestId: "req-1", code });
      finish({ ok: true, intent: "dGFzaw", id: INTENT, routine: TASK, deposited: true });
      await settled();
      expect(sent).toEqual([]);
      expect(cancels).toEqual([INTENT]);
    }
  });

  it("cancels the intent it sent when the server closes the request on another's, or on none of the kept ones, and keeps it when the server kept it", async () => {
    const closes: readonly [string, TaskKeyFrame, boolean][] = [
      ["another device's intent was kept", { type: "task_key", state: "closed", requestId: "req-1", code: "taken", intent: "o".repeat(43) }, true],
      ["the request was no longer open", { type: "task_key", state: "closed", requestId: "req-1", code: "expired" }, true],
      ["the intent was refused", { type: "task_key", state: "closed", requestId: "req-1", code: "refused" }, true],
      ["the run ended first", { type: "task_key", state: "closed", requestId: "req-1", code: "ended" }, true],
      ["its own intent was kept", { type: "task_key", state: "closed", requestId: "req-1", code: "taken", intent: INTENT }, false],
    ];
    for (const [, close, cancelled] of closes) {
      const { chat, sent, say } = fakeChat();
      const { device, cancels } = fakeDevice(sent);
      new TaskKeysCore(chat, device).start();
      say(open);
      await settled();
      say(close);
      await settled();
      expect(cancels).toEqual(cancelled ? [INTENT] : []);
    }
  });

  it("cancels the intent it signed when the connection could not carry it", async () => {
    const { chat, sent, say } = fakeChat({ "run-1": "Watch the flight price" }, false);
    const { device, cancels } = fakeDevice(sent);
    new TaskKeysCore(chat, device).start();
    say(open);
    await settled();
    expect(cancels).toEqual([INTENT]);
  });

  it("does not sign a request that was open before the core started: it takes up only what ended", async () => {
    const { chat, sent, ended } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    ended.push({ type: "task_key", state: "ended", task: TASK, run: "run-0", intent: INTENT });
    new TaskKeysCore(chat, device).start();
    await settled();
    expect(asked).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("cancels the intent of a task that ended, once, also one that ended before the core started", async () => {
    const { chat, sent, say, ended } = fakeChat();
    const { device, cancels } = fakeDevice(sent);
    const earlier: TaskKeyFrame = { type: "task_key", state: "ended", task: TASK, run: "run-0", intent: "e".repeat(43) };
    ended.push(earlier);
    const core = new TaskKeysCore(chat, device);
    core.start();
    const ending: TaskKeyFrame = { type: "task_key", state: "ended", task: TASK, run: "run-1", intent: INTENT };
    say(ending);
    say(ending);
    await settled();
    expect(cancels.sort()).toEqual(["e".repeat(43), INTENT].sort());
  });

  it("waits for the routines' own kept cancels to be sent before it cancels what ended earlier", async () => {
    const { chat, sent, ended } = fakeChat();
    const { device, cancels } = fakeDevice(sent);
    ended.push({ type: "task_key", state: "ended", task: TASK, run: "run-0", intent: INTENT });
    let done: () => void = () => undefined;
    new TaskKeysCore(chat, device).start(new Promise<void>((resolve) => (done = resolve)));
    await settled();
    expect(cancels).toEqual([]);
    done();
    await settled();
    expect(cancels).toEqual([INTENT]);
  });

  it("keeps the held runs the chat has, tells when they change, and drops a run when its task ended", async () => {
    const { chat, sent, say } = fakeChat();
    const { device } = fakeDevice(sent);
    const core = new TaskKeysCore(chat, device);
    core.start();
    let told = 0;
    core.subscribe(() => {
      told += 1;
    });
    expect(core.getSnapshot().held.size).toBe(0);
    say({ type: "task_key", state: "held", task: TASK, run: "run-1", until: UNTIL });
    expect(core.getSnapshot().held).toEqual(new Map([["run-1", UNTIL]]));
    say({ type: "task_key", state: "ended", task: TASK, run: "run-1", intent: INTENT });
    expect(core.getSnapshot().held.size).toBe(0);
    expect(told).toBe(2);
  });
});

describe("a task key that names `logins` (key release spec, rule 70)", () => {
  const withLogins: TaskKeyFrame = { ...open, scopes: ["core", "conversation", "logins", "profile"] };

  it("is signed with `logins` when the connection keeps the copies and the person has a login that says `own`", async () => {
    const { chat, sent, say } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    new TaskKeysCore({ ...chat, takesVaultPod: true, podLoginsHeard: { on: true } }, device, async () => true).start();
    say(withLogins);
    await settled();
    expect(asked).toEqual([{ task: TASK, scopes: ["core", "conversation", "logins", "profile"], days: 31, title: "Watch the flight price" }]);
    expect(sent).toEqual(["signed", "intent req-1 dGFzaw"]);
  });

  it("signs the key without `logins`, which the edge takes, when the person has no login that says `own`", async () => {
    const { chat, sent, say } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    new TaskKeysCore({ ...chat, takesVaultPod: true, podLoginsHeard: { on: true } }, device, async () => false).start();
    say(withLogins);
    await settled();
    expect(asked).toEqual([{ task: TASK, scopes: ["core", "conversation", "profile"], days: 31, title: "Watch the flight price" }]);
    expect(sent).toEqual(["signed", "intent req-1 dGFzaw"]);
  });

  it("signs the key without `logins` when the Sylo's list says it keeps no copies (`on: false`), though the person has an `own` login", async () => {
    const { chat, sent, say } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    new TaskKeysCore({ ...chat, takesVaultPod: true, podLoginsHeard: { on: false } }, device, async () => true).start();
    say(withLogins);
    await settled();
    expect(asked).toMatchObject([{ scopes: ["core", "conversation", "profile"] }]);
  });

  it("signs the key without `logins` on a connection that does not speak `vault_pod`", async () => {
    const { chat, sent, say } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    new TaskKeysCore({ ...chat, takesVaultPod: false }, device, async () => true).start();
    say(withLogins);
    await settled();
    expect(asked).toMatchObject([{ scopes: ["core", "conversation", "profile"] }]);
    expect(sent).toEqual(["signed", "intent req-1 dGFzaw"]);
  });

  it("signs the key without `logins` on a device with no Vault (a store build, a companion)", async () => {
    const { chat, sent, say } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    new TaskKeysCore({ ...chat, takesVaultPod: true, podLoginsHeard: { on: true } }, device).start();
    say(withLogins);
    await settled();
    expect(asked).toMatchObject([{ scopes: ["core", "conversation", "profile"] }]);
    expect(sent).toEqual(["signed", "intent req-1 dGFzaw"]);
  });

  it("signs the key without `logins` where the Sylo makes logins and the person has none of their own: a make asks for its own confirmation", async () => {
    const { chat, sent, say } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    new TaskKeysCore({ ...chat, takesVaultPod: true, podLoginsHeard: { on: true, makes: true } }, device, async () => false).start();
    say(withLogins);
    await settled();
    expect(asked).toMatchObject([{ scopes: ["core", "conversation", "profile"] }]);
  });

  it("signs the key without `logins` where the Sylo does not make, and on a device with no Vault even where it makes", async () => {
    for (const [heard, ownLogin] of [
      [{ on: true }, async () => false],
      [{ on: true, makes: true as const }, undefined],
    ] as const) {
      const { chat, sent, say } = fakeChat();
      const { device, asked } = fakeDevice(sent);
      new TaskKeysCore({ ...chat, takesVaultPod: true, podLoginsHeard: heard }, device, ownLogin).start();
      say(withLogins);
      await settled();
      expect(asked).toMatchObject([{ scopes: ["core", "conversation", "profile"] }]);
    }
  });

  it("leaves a request that does not name `logins` as it was, whatever the Vault holds", async () => {
    const { chat, sent, say } = fakeChat();
    const { device, asked } = fakeDevice(sent);
    new TaskKeysCore({ ...chat, takesVaultPod: true, podLoginsHeard: { on: true } }, device, async () => false).start();
    say(open);
    await settled();
    expect(asked).toHaveLength(1);
    expect(sent).toEqual(["signed", "intent req-1 dGFzaw"]);
  });
});
