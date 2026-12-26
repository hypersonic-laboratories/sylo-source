// This device's pass to one chat (the chats spec, rules 5 to 8): asked of its person's own object when it is needed, shared by everything that asks the chat,
// and asked for anew before the one held ends. It lies in memory alone.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { CHAT_PASS_MS, type ChatPassGiven } from "@sylo/protocol/chat";
import type { ChatAnswer } from "./chat-calls.ts";

/** How long before its end a pass is let go of for a newer one. */
export const RENEW_MS = 60_000;
/** A pass is base64url of 32 bytes (rule 5): nothing else goes into a header. */
const PASS_BYTES = 32;

export type HeldPass = Pick<ChatPassGiven, "pass" | "can">;

export class ChatPasses {
  readonly #chat: string;
  readonly #ask: () => Promise<ChatAnswer<ChatPassGiven>>;
  #held: (HeldPass & { readonly from: number }) | undefined;
  #asking: Promise<ChatAnswer<HeldPass>> | undefined;

  constructor(chat: string, ask: () => Promise<ChatAnswer<ChatPassGiven>>) {
    this.#chat = chat;
    this.#ask = ask;
  }

  /** What the pass held lets this device do, none while it has none. */
  get can(): HeldPass["can"] | undefined {
    return this.#held?.can;
  }

  /** How long until the pass held is to be renewed, by this device's own clock: 0 with none, and when the clock was set back. */
  get freshMs(): number {
    const age = this.#held === undefined ? Number.POSITIVE_INFINITY : Date.now() - this.#held.from;
    return age < 0 ? 0 : Math.max(0, CHAT_PASS_MS - RENEW_MS - age);
  }

  /** A pass that is good for a while yet, or why there is none. Everyone who waits for one shares the ask. */
  get(): Promise<ChatAnswer<HeldPass>> {
    if (this.#held !== undefined && this.freshMs > 0) {
      return Promise.resolve({ ok: true, value: this.#held });
    }
    this.#asking ??= this.#fresh().finally(() => {
      this.#asking = undefined;
    });
    return this.#asking;
  }

  /** The chat doesn't take `pass` any more. A newer one held stays. */
  drop(pass: string): void {
    if (this.#held?.pass === pass) {
      this.#held = undefined;
    }
  }

  async #fresh(): Promise<ChatAnswer<HeldPass>> {
    // counted from before the ask, so it never seems good for longer than it is
    const from = Date.now();
    let answer = await this.#ask();
    if (!answer.ok && answer.code === "unauthenticated") {
      // a proof that crossed a lock-out, or came twice, is refused: a new one is made once
      answer = await this.#ask();
    }
    if (!answer.ok) {
      return answer;
    }
    const { chat, pass, can } = answer.value;
    if (chat !== this.#chat) {
      return { ok: false, code: "another_chat" };
    }
    if (decodeBase64url(pass)?.length !== PASS_BYTES) {
      // not of the spec's form, so no answer
      return { ok: false, code: "network" };
    }
    this.#held = { pass, can, from };
    return { ok: true, value: this.#held };
  }
}
