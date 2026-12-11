// What the pod bundle tests share: a key-value store like the object's, a sealer that really scrambles (the counting sealer leaves the plaintext in the envelope, which would
// hide a bundle written unsealed), and a bundle made from a template.
import { TEMPLATES } from "@sylo/bundle/templates";
import { decodeToHostFrame, encodeHostFrame } from "@sylo/protocol/client/codec";
import type { HostCallFrame, ToHostFrame } from "@sylo/protocol/client/frames";
import { expect, vi } from "vitest";
import { type RecordContext, type Resealed, SealedStoreLocked, type Sealer } from "../sealed-store.ts";
import type { PodKv } from "./store.ts";

const encoder = new TextEncoder();

export class MapKv implements PodKv {
  readonly map = new Map<string, unknown>();
  get(key: string): unknown {
    return this.map.get(key);
  }
  put(key: string, value: unknown): void {
    this.map.set(key, value);
  }
  delete(key: string): boolean {
    return this.map.delete(key);
  }
  *list(options: { readonly prefix: string }): Iterable<[string, unknown]> {
    for (const entry of [...this.map.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      if (entry[0].startsWith(options.prefix)) {
        yield entry;
      }
    }
  }
}

/** Seals by xor with a byte of the context's id and appends the context, so a value opens only under the context it was sealed under. */
export class ScramblingSealer implements Sealer {
  unlocked: boolean = true;
  seal(ctx: RecordContext, plaintext: Uint8Array): Uint8Array {
    if (!this.unlocked) {
      throw new SealedStoreLocked();
    }
    const tag = encoder.encode(`${ctx.kind}:${ctx.id}`);
    const out = new Uint8Array(plaintext.length + tag.length + 1);
    for (let at = 0; at < plaintext.length; at += 1) {
      out[at] = (plaintext[at] as number) ^ 0x5a;
    }
    out.set(tag, plaintext.length);
    out[out.length - 1] = tag.length;
    return out;
  }
  open(ctx: RecordContext, envelope: Uint8Array): Uint8Array {
    if (!this.unlocked) {
      throw new SealedStoreLocked();
    }
    const tag = encoder.encode(`${ctx.kind}:${ctx.id}`);
    const length = envelope[envelope.length - 1];
    const held = new TextDecoder().decode(envelope.subarray(envelope.length - 1 - (length ?? 0), envelope.length - 1));
    if (held !== `${ctx.kind}:${ctx.id}` || length !== tag.length) {
      throw new Error("does not open under this context");
    }
    const body = envelope.subarray(0, envelope.length - 1 - tag.length);
    return body.map((byte) => byte ^ 0x5a);
  }
  sealToWait(): Uint8Array {
    throw new Error("not used");
  }
  sealWaiting(): Resealed {
    return { ok: false, code: "not_used" };
  }
}

/** The files of a template, with the manifest changed by `change`. */
export function bundleOf(kind: "app" | "skill" | "soul", patch: Record<string, unknown> = {}): Record<string, Uint8Array> {
  const files: Record<string, Uint8Array> = {};
  for (const [path, text] of Object.entries(TEMPLATES[kind])) {
    const patched = { ...(JSON.parse(path === "sylo.json" ? text : "{}") as Record<string, unknown>), ...patch };
    // a test that swaps in its own `app` still names a glyph of the pack, as every app must
    const app = patched.app as Record<string, unknown> | undefined;
    files[path] = encoder.encode(
      path === "sylo.json" ? JSON.stringify(kind === "app" && app !== undefined ? { ...patched, app: { glyph: "gauge", ...app } } : patched) : text,
    );
  }
  return files;
}

/** Whether `needle` appears anywhere in the bytes of a stored value. */
export function holds(value: unknown, needle: string): boolean {
  const bytes = value instanceof Uint8Array ? value : encoder.encode(typeof value === "string" ? value : JSON.stringify(value));
  const text = new TextDecoder("latin1").decode(bytes);
  return text.includes(needle);
}

/**
 * A linked computer's own connection for the end-to-end test: it keeps the calls it is sent and answers each one with what `answerWith` says (a `done` text), so a test can
 * count what reached it and read what it was asked.
 */
export class StubHost {
  readonly frames: ToHostFrame[] = [];
  readonly #socket: WebSocket;

  constructor(socket: WebSocket, answerWith: (call: HostCallFrame) => string) {
    this.#socket = socket;
    socket.addEventListener("message", (event) => {
      const decoded = decodeToHostFrame(typeof event.data === "string" ? event.data : new Uint8Array(event.data));
      if (!decoded.ok) {
        return;
      }
      this.frames.push(decoded.frame);
      if (decoded.frame.type === "host_call") {
        this.send({ type: "host_result", callId: decoded.frame.callId, outcome: "done", text: answerWith(decoded.frame), grant: "policy" });
      }
    });
    socket.accept();
  }

  send(frame: Parameters<typeof encodeHostFrame>[0]): void {
    this.#socket.send(encodeHostFrame(frame));
  }

  /** A ping the object answers after everything sent before it, so its pong says the object has taken the host's hello. */
  async synced(): Promise<void> {
    this.#socket.send('{ "v": 1, "type": "ping" }');
    await vi.waitFor(() => expect(this.frames.some((frame) => frame.type === "pong")).toBe(true), { timeout: 20_000 });
  }

  calls(): HostCallFrame[] {
    return this.frames.filter((frame): frame is HostCallFrame => frame.type === "host_call");
  }

  /** The program of each `code_exec` it was sent, in order. */
  programs(): string[] {
    return this.calls().map((call) => String((call.args as Record<string, unknown>).code ?? ""));
  }
}

/** The lines the object wrote for `event` while `spy` watched `console.log`, parsed. */
export function loggedLines(spy: ReturnType<typeof vi.spyOn>, event: string): Record<string, unknown>[] {
  return spy.mock.calls.flatMap(([line]: unknown[]) => {
    try {
      const parsed = JSON.parse(String(line)) as Record<string, unknown>;
      return parsed.event === event ? [parsed] : [];
    } catch {
      return [];
    }
  });
}
