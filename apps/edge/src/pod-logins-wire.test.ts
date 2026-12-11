import { env } from "cloudflare:workers";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import type { PodLoginsFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import type { Sylo } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { podCopy, podPerson } from "./test-pod.ts";

const modes = { ...env, SYLO: (env as unknown as { SYLO_MODES: typeof env.SYLO }).SYLO_MODES };
const _stubOf = (name: string): DurableObjectStub<Sylo> => modes.SYLO.get(modes.SYLO.idFromName(name));

async function speaking(name: string, caps: readonly string[] = ["vault_pod"]): Promise<{ readonly device: Device; readonly synced: ServerFrame[] }> {
  const device = await connect(name, modes);
  device.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", ...(caps.length === 0 ? {} : { caps: [...caps] }) });
  return { device, synced: await device.drain() };
}

const listsOf = (frames: readonly ServerFrame[]): PodLoginsFrame[] => frames.filter((frame): frame is PodLoginsFrame => frame.type === "pod_logins");
describe("in lab", { timeout: 60_000 }, () => {
  it("tells a device the list on its sync, keeps a put, tells every device, refuses a put below the version kept and keeps nothing a drop took away", async () => {
    const person = podPerson();
    const name = "pod-logins-lab";
    const { device, synced } = await speaking(name);
    expect(listsOf(synced)).toEqual([{ type: "pod_logins", on: true, logins: [] }]);
    const second = await connect(name, modes);
    second.send({ type: "hello", minor: CAPS_MINOR, afterSeq: 0, client: "test/1.0", caps: ["vault_pod"] });
    await second.drain();

    const copy = podCopy(person, { version: 2 });
    device.send(copy.put);
    const kept = { item: copy.item, version: 2, epoch: copy.epoch };
    expect(listsOf(await device.drain())).toEqual([{ type: "pod_logins", on: true, logins: [kept] }]);
    expect(listsOf(await second.drain())).toEqual([{ type: "pod_logins", on: true, logins: [kept] }]);

    const older = podCopy(person, { version: 1 }, copy.item);
    device.send(older.put);
    expect(listsOf(await device.drain())).toEqual([{ type: "pod_logins", on: true, logins: [kept], refused: { item: copy.item, code: "stale_item" } }]);
    // The other device is told the list, not the refusal.
    expect(listsOf(await second.drain())).toEqual([{ type: "pod_logins", on: true, logins: [kept] }]);

    device.send({ type: "pod_login_drop", item: copy.item });
    expect(listsOf(await device.drain())).toEqual([{ type: "pod_logins", on: true, logins: [] }]);
    device.send({ type: "pod_login_drop", item: copy.item });
    expect(listsOf(await device.drain())).toEqual([{ type: "pod_logins", on: true, logins: [] }]);
  });

  it("keeps 256 copies at most: the 257th item is refused too_many in the answer, and the list it tells still fits the frame", async () => {
    const person = podPerson();
    const { device } = await speaking("pod-logins-full");
    const base = podCopy(person).put;
    // Each put is answered with the whole list, so 256 of them are many frames: drained a quarter at a time, each in its own wait, on a busy machine.
    for (let n = 0; n < 256; n += 1) {
      device.send({ ...base, item: `item${String(n).padStart(18, "0")}` });
      if (n % 64 === 63) {
        await device.drain();
      }
    }
    device.send({ ...base, item: `item${String(256).padStart(18, "0")}` });
    const [last] = listsOf(await device.drain()).slice(-1);
    expect(last?.logins).toHaveLength(256);
    expect(last?.refused).toEqual({ item: `item${String(256).padStart(18, "0")}`, code: "too_many" });
  });

  it("is told the list again on a new connection, and the copy outlasts the connection that put it", async () => {
    const person = podPerson();
    const name = "pod-logins-lab-again";
    const { device } = await speaking(name);
    const copy = podCopy(person);
    device.send(copy.put);
    await device.drain();
    device.close();
    const { synced } = await speaking(name);
    expect(listsOf(synced)).toEqual([{ type: "pod_logins", on: true, logins: [{ item: copy.item, version: 1, epoch: copy.epoch }] }]);
  });

  it("sends nothing to a connection that did not say vault_pod, and refuses the frames from it", async () => {
    const person = podPerson();
    const { device, synced } = await speaking("pod-logins-nocap", []);
    expect(listsOf(synced)).toEqual([]);
    device.send(podCopy(person).put);
    const arrived = await device.drain();
    expect(arrived.find((frame) => frame.type === "error")).toMatchObject({ code: "unknown_frame" });
    expect(listsOf(arrived)).toEqual([]);
  });
});
