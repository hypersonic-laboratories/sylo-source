// An app's word that it is hidden (client protocol, rule 1018), in an account's Sylo in workerd: a connection of minor 189 says so and says it is
// in front again, a repeat changes nothing, a connection below the minor is refused the frame, and the edge lets go of a connection that stays
// hidden past its limit, which ends the views it opened.
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { HIDDEN_LIMIT_MS, VISIBILITY_MINOR } from "@sylo/protocol/client/visibility";
import { describe, expect, it } from "vitest";
import { CLIENT_TAG } from "./hosts.ts";
import { hiddenSinceOf, isHidden, setHidden } from "./sockets.ts";
import { syloStub } from "./sylo.ts";
import { connect } from "./test-device.ts";

const WAIT_MS = 10_000;

function hiddenOf(name: string): Promise<boolean[]> {
  return runInDurableObject(syloStub(env, name), (_instance, state) => state.getWebSockets(CLIENT_TAG).map((socket) => isHidden(socket)));
}

describe("a connection whose app is hidden", () => {
  it("is kept hidden since the frame that said so, in front again with the frame that says so, and a repeat changes nothing", async () => {
    const name = "visibility hide";
    const device = await connect(name);
    await device.open(0, VISIBILITY_MINOR);
    expect(await hiddenOf(name)).toEqual([false]);
    device.send({ type: "visibility", hidden: true });
    await device.drain();
    expect(await hiddenOf(name)).toEqual([true]);
    const since = await runInDurableObject(syloStub(env, name), (_instance, state) => state.getWebSockets(CLIENT_TAG).map((socket) => hiddenSinceOf(socket)));
    expect(since[0]).toBeGreaterThan(0);
    device.send({ type: "visibility", hidden: true });
    await device.drain();
    const again = await runInDurableObject(syloStub(env, name), (_instance, state) => state.getWebSockets(CLIENT_TAG).map((socket) => hiddenSinceOf(socket)));
    expect(again).toEqual(since);
    device.send({ type: "visibility", hidden: false });
    await device.drain();
    expect(await hiddenOf(name)).toEqual([false]);
  });

  it("is refused the frame below minor 189, as any frame a connection doesn't know, and stays in front", async () => {
    const name = "visibility old";
    const device = await connect(name);
    await device.open(0, VISIBILITY_MINOR - 1);
    device.send({ type: "visibility", hidden: true });
    const { frame } = await device.until((each) => each.type === "error", WAIT_MS);
    expect(frame).toMatchObject({ type: "error", code: "unknown_frame" });
    expect(await hiddenOf(name)).toEqual([false]);
  });

  it("is let go of by the edge once it has been hidden past the limit, and not before", async () => {
    const name = "visibility reap";
    const device = await connect(name);
    await device.open(0, VISIBILITY_MINOR);
    device.send({ type: "visibility", hidden: true });
    await device.drain();
    const stub = syloStub(env, name);
    // an alarm well inside the limit lets it be
    await runDurableObjectAlarm(stub);
    expect(await hiddenOf(name)).toEqual([true]);
    // the app was suspended and never came back: the limit has passed on the edge's clock
    await runInDurableObject(stub, (_instance, state) => {
      for (const socket of state.getWebSockets(CLIENT_TAG)) {
        setHidden(socket, Date.now() - HIDDEN_LIMIT_MS - 1);
      }
    });
    await runDurableObjectAlarm(stub);
    const closed = await Promise.race([device.closed, new Promise<undefined>((resolve) => setTimeout(resolve, WAIT_MS))]);
    expect(closed?.code).toBe(1013);
  });
});
