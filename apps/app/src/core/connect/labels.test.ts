import { describe, expect, it, vi } from "vitest";
import type { ConnectDevice, ConnectionView } from "./accounts.ts";
import { ConnectionLabels } from "./labels.ts";

const GMAIL: ConnectionView = {
  id: "conn-00000000000000001",
  provider: "gmail",
  providerName: "Gmail",
  label: "me@example.com",
  level: "act",
  lapsed: false,
  connectedAt: 1,
  backend: "native",
};

describe("connection labels", () => {
  it("names an account it read, and reads the connections again, once at a time, for one it doesn't know", async () => {
    const labels = new ConnectionLabels();
    let reads = 0;
    let answer: (views: readonly ConnectionView[]) => void = () => undefined;
    labels.readWith(() => {
      reads += 1;
      return new Promise((resolve) => {
        answer = resolve;
      });
    });
    const heard = vi.fn();
    labels.subscribe(heard);
    expect(labels.label(GMAIL.id)).toBeUndefined();
    expect(labels.label(GMAIL.id)).toBeUndefined();
    expect(reads).toBe(1);
    answer([GMAIL]);
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    expect(labels.label(GMAIL.id)).toBe("me@example.com");
    expect(reads).toBe(1);
  });

  it("learns from the connect core's reads, telling its listeners only when a label changed", async () => {
    const labels = new ConnectionLabels();
    let views: readonly ConnectionView[] = [GMAIL];
    const device: ConnectDevice = { ensureEpoch: async () => true, list: async () => views };
    const watched = labels.watching(device);
    const heard = vi.fn();
    const stop = labels.subscribe(heard);
    expect(await watched.list()).toEqual([GMAIL]);
    await watched.list();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(labels.label(GMAIL.id)).toBe("me@example.com");
    views = [{ ...GMAIL, label: "me@work.example.com" }];
    await watched.list();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(labels.label(GMAIL.id)).toBe("me@work.example.com");
    stop();
    views = [];
    await watched.list();
    expect(heard).toHaveBeenCalledTimes(2);
    expect(await watched.ensureEpoch()).toBe(true);
  });

  it("keeps what it knew when a read fails, and doesn't read without a way to", async () => {
    const labels = new ConnectionLabels();
    expect(labels.label(GMAIL.id)).toBeUndefined();
    labels.learn([GMAIL]);
    labels.readWith(async () => {
      throw new Error("offline");
    });
    expect(labels.label("conn-unknown")).toBeUndefined();
    await vi.waitFor(() => expect(labels.label(GMAIL.id)).toBe("me@example.com"));
  });
});
