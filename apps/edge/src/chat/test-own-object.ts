// Stands in for a person's own object to a chat's (`ChatOwnApi`): it answers what a test sets, and keeps what it was told, in order and across a restart. Bound as
// `CHAT_PEOPLE` in the tests (vitest.main.ts), and named as the real ones are, `<account>.main`.
import { DurableObject } from "cloudflare:workers";
import type { AccountSaid, ChatBell, ChatOwnApi, GroupNote, GroupOwnApi, GroupStanding, LineStatement } from "./own-object.ts";

export type OwnTold =
  | { readonly what: "asked"; readonly chat: string; readonly other?: string; readonly again: boolean }
  | ({ readonly what: "rang" } & ChatBell)
  | { readonly what: "sent"; readonly chat: string; readonly seq: number; readonly at: number }
  | { readonly what: "gone"; readonly chat: string; readonly other: string }
  | { readonly what: "stands"; readonly chat: string; readonly standing: GroupStanding; readonly by?: string; readonly at?: number; readonly invite?: number }
  | { readonly what: "joins"; readonly chat: string }
  | { readonly what: "note"; readonly chat: string; readonly after: LineStatement };

/** What the stand-in answers a group's ask for a line note: the statements, `none`, or a failure. */
export type NoteSaid = { readonly statements: readonly Uint8Array[] } | { readonly none: true } | { readonly fails: true };

export class TestOwnObject extends DurableObject implements ChatOwnApi, GroupOwnApi {
  #holds: "all" | "earlier" | "none" = "none";
  #holdsWhat: "asked" | "rang" | "stands" = "asked";
  readonly #held: (() => void)[] = [];

  /** What rule 15's ask is answered with from here on. */
  says(said: AccountSaid): void {
    this.ctx.storage.kv.put("says", said);
  }

  /** From here on every call fails, as when the object is out of reach, or answers again. A call that failed is told nothing, and counted. */
  fails(failing: boolean): void {
    this.ctx.storage.kv.put("fails", failing);
  }

  /** How many calls failed so. */
  failed(): number {
    return this.ctx.storage.kv.get<number>("failed") ?? 0;
  }

  /**
   * Which asks, or bells, are heard with their answer, made then, held back: every one from here on, those held `earlier` alone while later ones are answered, or
   * none, which lets go what is held.
   */
  holds(which: "all" | "earlier" | "none", what: "asked" | "rang" | "stands" = "asked"): void {
    this.#holds = which;
    this.#holdsWhat = what;
    if (which === "none") {
      for (const letGo of this.#held.splice(0)) {
        letGo();
      }
    }
  }

  /** How many answers are held back. */
  held(): number {
    return this.#held.length;
  }

  told(): readonly OwnTold[] {
    return this.ctx.storage.kv.get<OwnTold[]>("told") ?? [];
  }

  async chatAsks({ chat, account, other, again }: Parameters<ChatOwnApi["chatAsks"]>[0], direct = true): Promise<AccountSaid> {
    this.#keep(account, { what: "asked", chat, ...(direct ? { other } : {}), again });
    const said = this.ctx.storage.kv.get<AccountSaid>("says");
    await this.#answers("asked");
    if (said === undefined) {
      throw new Error("a test's own object says nothing yet");
    }
    return said;
  }

  /** What a group's ask before a `join` is answered with from here on (rule 42): `ok` unless the person is in too many groups. */
  joins(ok: boolean): void {
    this.ctx.storage.kv.put("joins", ok);
  }

  /** What a group's ask for a line note is answered with from here on (rule 44). */
  notes(said: NoteSaid): void {
    this.ctx.storage.kv.put("note", said);
  }

  groupAsks({ chat, account, again }: Parameters<GroupOwnApi["groupAsks"]>[0]): Promise<AccountSaid> {
    return this.chatAsks({ chat, account, other: "", again }, false);
  }

  async groupStands({ chat, account, standing, by, at, invite }: Parameters<GroupOwnApi["groupStands"]>[0]): Promise<void> {
    this.#keep(account, {
      what: "stands",
      chat,
      standing,
      ...(by === undefined ? {} : { by }),
      ...(at === undefined ? {} : { at }),
      ...(invite === undefined ? {} : { invite }),
    });
    await this.#answers("stands");
  }

  groupJoins({
    chat,
    account,
  }: Parameters<GroupOwnApi["groupJoins"]>[0]): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: "too_many_groups" }> {
    this.#keep(account, { what: "joins", chat });
    return Promise.resolve(this.ctx.storage.kv.get<boolean>("joins") === false ? { ok: false, code: "too_many_groups" } : { ok: true });
  }

  async groupNote({ chat, account, after }: Parameters<GroupOwnApi["groupNote"]>[0]): Promise<GroupNote> {
    this.#keep(account, { what: "note", chat, after });
    const said = this.ctx.storage.kv.get<NoteSaid>("note");
    await this.#answers("asked");
    if (said === undefined || "fails" in said) {
      throw new Error("no note to give");
    }
    return said;
  }

  async chatRings(bell: ChatBell): Promise<void> {
    this.#keep(bell.account, { what: "rang", ...bell });
    await this.#answers("rang");
  }

  chatSent({ chat, account, seq, at }: Parameters<ChatOwnApi["chatSent"]>[0]): Promise<void> {
    this.#keep(account, { what: "sent", chat, seq, at });
    return Promise.resolve();
  }

  chatOtherGone({ chat, account, other }: Parameters<ChatOwnApi["chatOtherGone"]>[0]): Promise<void> {
    this.#keep(account, { what: "gone", chat, other });
    return Promise.resolve();
  }

  /** Waits while the answers of `what` are held back. */
  async #answers(what: "asked" | "rang" | "stands"): Promise<void> {
    if (this.#holds === "all" && this.#holdsWhat === what) {
      await new Promise<void>((resolve) => {
        this.#held.push(resolve);
      });
    }
  }

  /** Refuses what is for another account, as the interface asks. */
  #keep(account: string, told: OwnTold): void {
    if (this.ctx.id.name !== `${account}.main`) {
      throw new Error("asked for another account");
    }
    if (this.ctx.storage.kv.get<boolean>("fails") === true) {
      this.ctx.storage.kv.put("failed", this.failed() + 1);
      throw new Error("out of reach");
    }
    this.ctx.storage.kv.put("told", [...this.told(), told]);
  }
}
