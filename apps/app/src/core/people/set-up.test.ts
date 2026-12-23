// The set-up run on demand (./set-up.ts): what an invite and a join do on an account with no line yet, over the stand-in world.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { saveMyCard } from "./cards.ts";
import { makeInvite } from "./invites.ts";
import type { LinksContext } from "./link-context.ts";
import type { Published } from "./own-line.ts";
import { join, openLink } from "./redeem.ts";
import { setUpProblem } from "./set-up.ts";
import { firstIdOf, LinkWorld, type Side, sideOf } from "./test-links.ts";

const crypto = await SyloCrypto.instantiate(await loadModule(), { environment: "staging" });

/** A phone whose account has a card and no line, whose set-up comes to `outcome` and makes the line where that is `published`. */
async function unready(side: Side, outcome: Published | Error) {
  let looks = 0;
  let first: Uint8Array | undefined;
  const ctx: LinksContext = {
    ...side.ctx,
    firstId: async () => first,
    setUp: async () => {
      looks += 1;
      if (outcome instanceof Error) {
        throw outcome;
      }
      if (outcome.state === "published") {
        first = firstIdOf(side.device.account());
      }
      return outcome;
    },
  };
  expect(await saveMyCard(ctx, { name: "Hamed", creature: "bunny" })).toMatchObject({ ok: true });
  return { ctx, looks: () => looks };
}

describe("the set-up, run when the person asks for something that needs it", () => {
  it("makes the line and then the invite, in one tap", async () => {
    const side = sideOf(new LinkWorld(), crypto, 1);
    const phone = await unready(side, { state: "published" });
    expect(await makeInvite(phone.ctx)).toMatchObject({ ok: true });
    expect(phone.looks()).toBe(1);
    expect(await makeInvite(phone.ctx)).toMatchObject({ ok: true });
    expect(phone.looks()).toBe(1);
  });

  it("makes the line and then joins, in one tap", async () => {
    const world = new LinkWorld();
    const sam = sideOf(world, crypto, 1);
    await saveMyCard(sam.ctx, { name: "Sam", creature: "fox" });
    const made = await makeInvite(sam.ctx);
    if (!made.ok) {
      throw new Error(made.code);
    }
    const phone = await unready(sideOf(world, crypto, 2), { state: "published" });
    const look = await openLink(phone.ctx, made.url);
    if (look.state !== "ready") {
      throw new Error(look.state);
    }
    expect(await join(phone.ctx, look.look)).toMatchObject({ state: "joined" });
    expect(phone.looks()).toBe(1);
  });

  it.each([
    ["cores", "old_devices"],
    ["unavailable_here", "old_app"],
    ["no_signer", "other_phone"],
    ["cancelled", "not_confirmed"],
    ["invalidated", "set_up_broken"],
    ["failed", "not_confirmed"],
    ["network", "network"],
    ["rotation", "line_required"],
  ])("says what stops it: %s is %s", async (why, code) => {
    const phone = await unready(sideOf(new LinkWorld(), crypto, 1), { state: "waiting", why });
    expect(await makeInvite(phone.ctx)).toEqual({ ok: false, code });
  });

  it("a look that throws, or a build with none, reads as still setting up; a broken line never does", async () => {
    const phone = await unready(sideOf(new LinkWorld(), crypto, 1), new Error("gone"));
    expect(await makeInvite(phone.ctx)).toEqual({ ok: false, code: "line_required" });
    expect(setUpProblem({ state: "broken", why: "line_broken" })).toBe("set_up_broken");
    expect(setUpProblem(undefined)).toBe("line_required");
  });

  it("sends a card the backend lacks, and says what stopped that, running the set-up once a tap", async () => {
    const world = new LinkWorld();
    const side = sideOf(world, crypto, 1);
    let looks = 0;
    let outcome: Published = { state: "waiting", why: "cores" };
    let hasCard = false;
    const ctx: LinksContext = {
      ...side.ctx,
      person: async (account) => {
        const read = await side.ctx.person(account);
        return read.ok && !hasCard ? { ok: true, line: read.line, card: undefined } : read;
      },
      setUp: async () => {
        looks += 1;
        hasCard = outcome.state === "published";
        return outcome;
      },
    };
    await saveMyCard(ctx, { name: "Sam", creature: "fox" });
    expect(await makeInvite(ctx)).toEqual({ ok: false, code: "old_devices" });
    expect(looks).toBe(1);
    outcome = { state: "published" };
    expect(await makeInvite(ctx)).toMatchObject({ ok: true });
    expect(looks).toBe(2);
  });
});
