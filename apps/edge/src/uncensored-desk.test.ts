// The person's Uncensored record: written only by the tap's methods, sealed to `core`, current only while its terms version is no older than the section's last change,
// the switch needs a current record, a side chat is fixed only while both hold, and the record goes with the account.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { UNCENSORED_TERMS_SINCE } from "@sylo/protocol/client/uncensored";
import { describe, expect, it } from "vitest";
import type { NewsPool } from "./news-pool.ts";
import { UncensoredDesk } from "./uncensored-desk.ts";

const namespace = (env as unknown as { NEWS_POOL: DurableObjectNamespace<NewsPool> }).NEWS_POOL;

function keys(gone = { value: false }) {
  return {
    holds: () => !gone.value,
    seal: (ctx: { version: number; scope?: string; kind?: string }, plain: Uint8Array) =>
      new TextEncoder().encode(`sealed:${ctx.scope}:${ctx.kind}:${ctx.version}:${new TextDecoder().decode(plain)}`),
    open: (ctx: { version: number; scope?: string; kind?: string }, sealed: Uint8Array) => {
      const prefix = `sealed:${ctx.scope}:${ctx.kind}:${ctx.version}:`;
      const text = new TextDecoder().decode(sealed);
      if (!text.startsWith(prefix)) {
        throw new Error("wrong context");
      }
      return new TextEncoder().encode(text.slice(prefix.length));
    },
  };
}

async function withDesk(run: (desk: UncensoredDesk, state: DurableObjectState, rekeys: number[]) => void, gone = { value: false }): Promise<void> {
  const stub = namespace.get(namespace.newUniqueId());
  await runInDurableObject(stub, (_instance, state) => {
    const rekeys: number[] = [];
    run(
      new UncensoredDesk({ storage: state.storage, keys: keys(gone) as never, accountId: "acct", now: () => 1234, rekey: () => void rekeys.push(1) }),
      state,
      rekeys,
    );
    return Promise.resolve();
  });
}

describe("the Uncensored record", () => {
  it("begins as not accepted, off, with no chats", async () => {
    await withDesk((desk) => {
      expect(desk.read()).toEqual({ on: false, chats: [] });
      expect(desk.account(true)).toEqual({ id: "acct", modeCarriesIt: true, on: false, accepted: undefined });
    });
  });

  it("keeps the version the device showed and the object's clock, sealed to core, with no words", async () => {
    await withDesk((desk, state) => {
      expect(desk.accept(UNCENSORED_TERMS_SINCE)).toBeUndefined();
      expect(desk.read()?.accepted).toEqual({ termsVersion: UNCENSORED_TERMS_SINCE, at: 1234 });
      const row = state.storage.sql.exec("SELECT sealed FROM uncensored_record").toArray()[0];
      const text = new TextDecoder().decode(new Uint8Array(row?.sealed as ArrayBuffer));
      expect(text.startsWith("sealed:core:uncensored:1:")).toBe(true);
    });
  });

  it("refuses a version older than the section's last change and changes nothing", async () => {
    await withDesk((desk) => {
      expect(desk.accept("2020-01-01")).toBe("stale_terms");
      expect(desk.read()?.accepted).toBeUndefined();
    });
  });

  it("turns on only after a current acceptance, turns off at any time, and keeps the record when off", async () => {
    await withDesk((desk) => {
      expect(desk.set(true)).toBe("not_accepted");
      desk.accept(UNCENSORED_TERMS_SINCE);
      expect(desk.set(true)).toBeUndefined();
      expect(desk.account(true)?.on).toBe(true);
      expect(desk.set(false)).toBeUndefined();
      expect(desk.read()).toMatchObject({ on: false, accepted: { termsVersion: UNCENSORED_TERMS_SINCE } });
    });
  });

  it("fixes a side chat only while accepted, current and on, and never twice", async () => {
    await withDesk((desk) => {
      expect(desk.fix("side-1")).toBe("not_accepted");
      desk.accept(UNCENSORED_TERMS_SINCE);
      expect(desk.fix("side-1")).toBe("off");
      desk.set(true);
      expect(desk.fix("side-1")).toBeUndefined();
      expect(desk.fix("side-1")).toBeUndefined();
      expect(desk.read()?.chats).toEqual(["side-1"]);
      expect(desk.fixed("side-1")).toBe(true);
      expect(desk.fixed("side-2")).toBe(false);
    });
  });

  it("is unreadable without the keys, asks the devices for a session on a write, and goes with the account", async () => {
    const gone = { value: false };
    await withDesk((desk, state, rekeys) => {
      desk.accept(UNCENSORED_TERMS_SINCE);
      gone.value = true;
      desk.dropped();
      expect(desk.read()).toBeUndefined();
      expect(desk.account(true)).toBeUndefined();
      expect(desk.set(true)).toBe("unavailable");
      expect(rekeys).toHaveLength(1);
      gone.value = false;
      desk.forget();
      expect(state.storage.sql.exec("SELECT * FROM uncensored_record").toArray()).toHaveLength(0);
    }, gone);
  });
});
