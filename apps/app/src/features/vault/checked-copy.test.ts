// A number that needs the Vault's check before it can be copied: a refused write keeps it for the retry tap, which writes before awaiting anything.
import { describe, expect, it, vi } from "vitest";
import { createCheckedCopy } from "./checked-copy.ts";

describe("a checked copy", () => {
  it("checks, writes, and keeps nothing when the write landed", async () => {
    const write = vi.fn(async () => true);
    const check = vi.fn(async () => "4242");
    const copy = createCheckedCopy(write);
    expect(await copy.copy(null, check)).toBe(true);
    expect(write).toHaveBeenCalledWith("4242");
    expect(await copy.copy(null, check)).toBe(true);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("does not write when the check did not pass", async () => {
    const write = vi.fn(async () => true);
    expect(await createCheckedCopy(write).copy(null, async () => null)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });

  it("keeps a checked number whose write was refused, and writes it from the next tap without checking again or awaiting first", async () => {
    let landed = false;
    const write = vi.fn(async () => landed);
    const check = vi.fn(async () => "4242");
    const copy = createCheckedCopy(write);
    expect(await copy.copy(null, check)).toBe(false);
    expect(check).toHaveBeenCalledTimes(1);
    landed = true;
    const retry = copy.copy(null, check);
    // the write is called in the same turn as the tap: nothing was awaited before it
    expect(write).toHaveBeenCalledTimes(2);
    expect(await retry).toBe(true);
    expect(check).toHaveBeenCalledTimes(1);
    // and it is not kept once it landed: the next copy asks again
    await copy.copy(null, check);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("forgets the kept number when told to", async () => {
    const write = vi.fn(async () => false);
    const check = vi.fn(async () => "4242");
    const copy = createCheckedCopy(write);
    await copy.copy(null, check);
    copy.drop();
    await copy.copy(null, check);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("writes a number that is on the screen without a check, and keeps nothing of it", async () => {
    const write = vi.fn(async () => false);
    const check = vi.fn(async () => "other");
    const copy = createCheckedCopy(write);
    expect(await copy.copy("shown", check)).toBe(false);
    expect(write).toHaveBeenCalledWith("shown");
    expect(check).not.toHaveBeenCalled();
    await copy.copy(null, check);
    expect(check).toHaveBeenCalledTimes(1);
  });

  // the three events useSecret wires to the kept number: each must leave the next tap checking again
  const keptAfterRefusal = async () => {
    const check = vi.fn(async () => "4242");
    const copy = createCheckedCopy(async () => false);
    await copy.copy(null, check);
    return { copy, check };
  };

  it("keeps the number while the line says Tap to copy, and forgets it once the line is over", async () => {
    const { copy, check } = await keptAfterRefusal();
    copy.phase("refused");
    await copy.copy(null, check);
    expect(check).toHaveBeenCalledTimes(1);
    copy.phase("idle");
    await copy.copy(null, check);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("forgets it when the app leaves the foreground, and not while it is active", async () => {
    const { copy, check } = await keptAfterRefusal();
    copy.appState("active");
    await copy.copy(null, check);
    expect(check).toHaveBeenCalledTimes(1);
    copy.appState("background");
    await copy.copy(null, check);
    expect(check).toHaveBeenCalledTimes(2);
  });

  it("forgets it when dropped on unmount", async () => {
    const { copy, check } = await keptAfterRefusal();
    copy.drop();
    await copy.copy(null, check);
    expect(check).toHaveBeenCalledTimes(2);
  });
});
