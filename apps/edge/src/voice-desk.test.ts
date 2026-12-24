// The desk that hears takes, on its own with a stand-in host: what the wire tests can't reach, such as a restart, the day's count and a break
// after the provider has answered.
import type { PersonRecord } from "@sylo/loop/store";
import type { VoiceClip } from "@sylo/loop/voice-store";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ServerFrame, VoiceFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { TranscribeError, type Transcriber } from "./model/transcribe.ts";
import { MAX_HEARING, VOICE_TAKES_A_MINUTE, VoiceDesk, type VoiceHost } from "./voice.ts";

const socket = {} as WebSocket;
const TEN_SECONDS = 10_000;

function frame(id: string, over: Partial<VoiceFrame> = {}): VoiceFrame {
  return {
    type: "voice",
    clientMessageId: id,
    part: 1,
    parts: 1,
    format: "webm",
    ms: 3000,
    level: 60,
    data: encodeBase64url(new Uint8Array([1, 2, 3, 4])),
    ...over,
  };
}

function setup(over: Partial<VoiceHost> = {}, hear: Transcriber["transcribe"] = () => Promise.resolve({ text: "hello", seconds: 3, costUsd: 0 })) {
  const sent: ServerFrame[] = [];
  const clips = new Map<string, VoiceClip>();
  const admitted: PersonRecord[] = [];
  const work: Promise<unknown>[] = [];
  const failures: unknown[] = [];
  const clock = { at: 1_000_000 };
  const heard: Parameters<Transcriber["transcribe"]>[] = [];
  const host: VoiceHost = {
    log: () => undefined,
    voice: {
      put: (clip) => Promise.resolve(void clips.set(clip.id, clip) === undefined),
      get: (id) => Promise.resolve(clips.get(id)),
      remove: (id) => Promise.resolve(clips.delete(id)),
      usage: () => Promise.resolve({ count: clips.size, bytes: 0 }),
    },
    now: () => clock.at,
    ready: () => true,
    words: () => [],
    transcriber: () => ({
      transcribe: (...args) => {
        heard.push(args);
        return hear(...args);
      },
    }),
    newId: () => `clip-${clips.size + 1}-${admitted.length}`,
    sendTo: (_socket, out) => void sent.push(out),
    acked: () => Promise.resolve(undefined),
    rekey: () => undefined,
    admit: (_socket, message) => {
      admitted.push(message);
      return Promise.resolve("created");
    },
    serialize: (task) => task(),
    keepAlive: (promise) => void work.push(promise),
    failed: (error) => void failures.push(error),
    ...over,
  };
  const settle = async () => {
    await Promise.all(work);
  };
  return { desk: new VoiceDesk(host), sent, clips, admitted, settle, failures, clock, heard };
}

const results = (sent: readonly ServerFrame[]) => sent.flatMap((out) => (out.type === "voice_result" ? [`${out.clientMessageId}:${out.code}`] : []));

describe("a take whose parts the object lost", () => {
  it("is told to send again, once, when a later part arrives alone, and is heard when the whole take comes", async () => {
    const { desk, sent, admitted, settle } = setup();
    await desk.receive(socket, frame("v-1", { part: 2, parts: 2 }));
    await desk.receive(socket, frame("v-1", { part: 2, parts: 2 }));
    expect(results(sent)).toEqual(["v-1:resend"]);
    await desk.receive(socket, frame("v-1", { part: 1, parts: 2 }));
    await desk.receive(socket, frame("v-1", { part: 2, parts: 2 }));
    await settle();
    expect(admitted.map((message) => message.clientMessageId)).toEqual(["v-1"]);
  });

  it("is acknowledged again, and never heard again, when its message is kept from before the restart", async () => {
    const { desk, sent, heard, admitted } = setup({ acked: (id) => Promise.resolve(id === "v-1" ? { seq: 7, at: 555 } : undefined) });
    await desk.receive(socket, frame("v-1", { part: 2, parts: 2 }));
    await desk.receive(socket, frame("v-1"));
    expect(sent).toEqual([
      { type: "ack", clientMessageId: "v-1", seq: 7, at: 555 },
      { type: "ack", clientMessageId: "v-1", seq: 7, at: 555 },
    ]);
    expect(heard).toEqual([]);
    expect(admitted).toEqual([]);
  });
});

describe("what a take may cost", () => {
  it("is refused as nothing heard, before the provider, when the meter saw no voice at all", async () => {
    const { desk, sent, heard, settle } = setup();
    await desk.receive(socket, frame("v-1", { level: 14 }));
    await settle();
    expect(results(sent)).toEqual(["v-1:nothing_heard"]);
    expect(heard).toEqual([]);
  });

  it("hears at most two takes at once and answers the next busy without reading it", async () => {
    const gate = { open: false as boolean };
    const { desk, sent, heard, settle, admitted } = setup({}, async () => {
      while (!gate.open) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      return { text: "hello", seconds: 1, costUsd: 0 };
    });
    for (let take = 1; take <= MAX_HEARING + 1; take += 1) {
      await desk.receive(socket, frame(`v-${take}`));
    }
    await vi.waitFor(() => expect(heard).toHaveLength(MAX_HEARING));
    expect(results(sent)).toEqual([`v-${MAX_HEARING + 1}:busy`]);
    gate.open = true;
    await settle();
    expect(admitted).toHaveLength(MAX_HEARING);
    await desk.receive(socket, frame("v-9"));
    await settle();
    expect(admitted).toHaveLength(MAX_HEARING + 1);
  });

  it("has no count of takes for a day: a long day of takes is all heard, a minute's burst past the guard is answered busy", async () => {
    const { desk, sent, heard, settle, clock } = setup();
    for (let take = 0; take < 300; take += 1) {
      clock.at += TEN_SECONDS;
      await desk.receive(socket, frame(`d-${take}`));
      await settle();
    }
    expect(heard).toHaveLength(300);
    expect(results(sent)).toEqual([]);
    clock.at += 120_000;
    for (let take = 0; take <= VOICE_TAKES_A_MINUTE; take += 1) {
      clock.at += 100;
      await desk.receive(socket, frame(`b-${take}`));
      await settle();
    }
    expect(results(sent)).toEqual([`b-${VOICE_TAKES_A_MINUTE}:busy`]);
    expect(VOICE_TAKES_A_MINUTE).toBe(30);
  });

  it("answers day_limit when the account's day of paid work is used up, as chat does, and the person may send it again", async () => {
    const { desk, sent, settle, admitted } = setup({}, () => Promise.reject(new TranscribeError("day_limit")));
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(results(sent)).toEqual(["v-1:day_limit"]);
    expect(admitted).toEqual([]);
  });

  it("still hears and sends a take when the clip store is full, and keeps no clip for it", async () => {
    const { desk, settle, admitted, clips } = setup({
      voice: {
        put: () => Promise.resolve(false),
        get: () => Promise.resolve(undefined),
        remove: () => Promise.resolve(false),
        usage: () => Promise.resolve({ count: 9999, bytes: 128 * 1024 * 1024 }),
      },
    });
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(admitted).toHaveLength(1);
    expect(admitted[0]).toMatchObject({ from: "person", text: "hello", clientMessageId: "v-1", voice: { ms: expect.any(Number) } });
    expect(admitted[0]?.voice).not.toHaveProperty("clip");
    expect(clips.size).toBe(0);
  });
});

describe("a take a password is said in", () => {
  // The clip store stands in with a count of writes: a clip written and then removed would still have been written.
  function counted(text: string) {
    const put = vi.fn<VoiceHost["voice"]["put"]>(() => Promise.resolve(true));
    const voice = { put, get: () => Promise.resolve(undefined), remove: () => Promise.resolve(false), usage: () => Promise.resolve({ count: 0, bytes: 0 }) };
    return { put, ...setup({ voice }, () => Promise.resolve({ text, seconds: 3, costUsd: 0 })) };
  }

  it.each([
    ["by its shape", "Save my login for example.com, user sam@example.com password Hunter2!xyz"],
    ["only by its place", "My roboform password is correct horse battery staple."],
  ])("found %s: sent as any other, with its clip never written", async (_how, text) => {
    const { desk, sent, admitted, settle, put, heard } = counted(text);
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(put).not.toHaveBeenCalled();
    // The words go on whole: admission cuts them, and opens the Vault from what it cut.
    expect(admitted).toEqual([{ from: "person", text, clientMessageId: "v-1", voice: { ms: 3000 } }]);
    expect(results(sent)).toEqual([]);
    // Sent again after a reconnect, it is answered from the message and not heard twice.
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(heard).toHaveLength(1);
    expect(put).not.toHaveBeenCalled();
  });

  it("is told from talk about passwords, whose clip is kept", async () => {
    const { desk, admitted, settle, put } = counted("I forgot my password for the password manager");
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(put).toHaveBeenCalledTimes(1);
    expect(admitted[0]?.voice).toHaveProperty("clip");
  });

  it("keeps the take for the device to send again when the provider failed, and no clip once it is heard", async () => {
    let fails = true;
    const put = vi.fn<VoiceHost["voice"]["put"]>(() => Promise.resolve(true));
    const voice = { put, get: () => Promise.resolve(undefined), remove: () => Promise.resolve(false), usage: () => Promise.resolve({ count: 0, bytes: 0 }) };
    const { desk, sent, admitted, settle } = setup({ voice }, () => {
      if (fails) {
        fails = false;
        return Promise.reject(new TranscribeError("unavailable"));
      }
      return Promise.resolve({ text: "my password is Hunter2!xyz", seconds: 3, costUsd: 0 });
    });
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(results(sent)).toEqual(["v-1:unavailable"]);
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(admitted).toHaveLength(1);
    expect(put).not.toHaveBeenCalled();
  });
});

describe("a break after the provider has answered", () => {
  it("takes the clip away, tells the person it did not work and reports the failure", async () => {
    const boom = new Error("store broke");
    const { desk, sent, clips, settle, failures } = setup({
      admit: () => Promise.reject(boom),
    });
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(results(sent)).toEqual(["v-1:unavailable"]);
    expect(clips.size).toBe(0);
    expect(failures).toEqual([boom]);
  });

  it("keeps no clip for a message that could not be kept, and hears the take again when the device sends it again", async () => {
    let first = true;
    const { desk, clips, settle, heard } = setup({
      admit: () => {
        const answer = first ? "unstored" : "created";
        first = false;
        return Promise.resolve(answer);
      },
    });
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(clips.size).toBe(0);
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(heard).toHaveLength(2);
    expect(clips.size).toBe(1);
  });

  it("answers the provider's own code for a take it refused", async () => {
    const { desk, sent, settle } = setup({}, () => Promise.reject(new TranscribeError("busy")));
    await desk.receive(socket, frame("v-1"));
    await settle();
    expect(results(sent)).toEqual(["v-1:busy"]);
  });
});

describe("a take sent as a draft (rule 789)", () => {
  const draft = (id: string, over: Partial<VoiceFrame> = {}) => frame(id, { draft: true, ...over });
  const texts = (sent: readonly ServerFrame[]) => sent.flatMap((out) => (out.type === "voice_text" ? [`${out.clientMessageId}:${out.text}`] : []));

  it("is written down and the words go back to the connection that sent it, with no message, no clip and no acknowledgement", async () => {
    const { desk, sent, admitted, clips, settle } = setup({}, () => Promise.resolve({ text: "  call the dentist  ", seconds: 3, costUsd: 0 }));
    await desk.receive(socket, draft("v-1"));
    await settle();
    expect(sent).toEqual([{ type: "voice_text", clientMessageId: "v-1", text: "call the dentist" }]);
    expect(admitted).toEqual([]);
    expect(clips.size).toBe(0);
  });

  it("puts right the person's custom words, as a spoken message does", async () => {
    const { desk, sent, settle } = setup({ words: () => [{ word: "Sylo", heard: ["silo"] }] }, () =>
      Promise.resolve({ text: "ask silo to call", seconds: 1, costUsd: 0 }),
    );
    await desk.receive(socket, draft("v-1"));
    await settle();
    expect(texts(sent)).toEqual(["v-1:ask Sylo to call"]);
  });

  it("refuses with the same codes: nothing heard, unavailable and the day's limit", async () => {
    const quiet = setup({}, () => Promise.resolve({ text: "", seconds: 1, costUsd: 0 }));
    await quiet.desk.receive(socket, draft("v-1"));
    await quiet.settle();
    expect(results(quiet.sent)).toEqual(["v-1:nothing_heard"]);
    const down = setup({}, () => Promise.reject(new TranscribeError("unavailable")));
    await down.desk.receive(socket, draft("v-1"));
    await down.settle();
    expect(results(down.sent)).toEqual(["v-1:unavailable"]);
    const spent = setup({}, () => Promise.reject(new TranscribeError("day_limit")));
    await spent.desk.receive(socket, draft("v-1"));
    await spent.settle();
    expect(results(spent.sent)).toEqual(["v-1:day_limit"]);
    expect(texts(spent.sent)).toEqual([]);
  });

  it("is answered again with the same words, and never heard or paid for twice, when it is sent again", async () => {
    const { desk, sent, heard, settle } = setup();
    await desk.receive(socket, draft("v-1"));
    await settle();
    await desk.receive(socket, draft("v-1"));
    expect(texts(sent)).toEqual(["v-1:hello", "v-1:hello"]);
    expect(heard).toHaveLength(1);
  });

  it("is refused when its parts disagree about being a draft", async () => {
    const { desk, sent } = setup();
    await desk.receive(socket, draft("v-1", { part: 1, parts: 2 }));
    await desk.receive(socket, frame("v-1", { part: 2, parts: 2 }));
    expect(results(sent)).toEqual(["v-1:invalid"]);
  });

  it("is not taken for a take already acknowledged as a message, which a draft under that id could not be", async () => {
    const { desk, sent, heard, settle } = setup({ acked: (id) => Promise.resolve(id === "v-1" ? { seq: 7, at: 555 } : undefined) });
    await desk.receive(socket, draft("v-1"));
    await settle();
    expect(sent.filter((out) => out.type === "ack")).toEqual([]);
    expect(heard).toHaveLength(1);
  });

  it("is forgotten with the object's memory", async () => {
    const { desk, sent, heard, settle } = setup();
    await desk.receive(socket, draft("v-1"));
    await settle();
    desk.forget();
    await desk.receive(socket, draft("v-1"));
    await settle();
    expect(heard).toHaveLength(2);
    expect(texts(sent)).toHaveLength(2);
  });
});
