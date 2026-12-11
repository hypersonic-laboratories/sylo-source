// Where this device's own chain says the Sylo lives, as Pod reads it to tell the window of the computer that hosts from any other device: on this
// very device, on another, in the cloud, or not known where there is no device here. Read from the device alone, with nothing asked of the backend.
import { describe, expect, it } from "vitest";

import { memoryStore } from "../platform/device-store.ts";
import type { DevicesDevice } from "./device.ts";
import { DevicesCore } from "./devices-core.ts";

const ME = new Uint8Array(16).fill(7);
const OTHER = new Uint8Array(16).fill(8);

function unused(): never {
  throw new Error("reading where the Sylo lives asks for nothing else");
}

/** This device, whose chain's last head names `home` (null: the cloud), or a device with no reader of it. */
function device(home: Uint8Array | null | "unread"): DevicesDevice {
  return {
    id: ME,
    account: unused,
    listed: unused,
    pin: unused,
    heads: unused,
    adoptChain: unused,
    keepHead: unused,
    headOf: unused,
    removalBlocked: unused,
    signRemoval: unused,
    ...(home === "unread" ? {} : { home: () => home }),
    requestProof: unused,
    sealRecord: unused,
    openRecord: unused,
    encodeValue: unused,
    decodeValue: unused,
  };
}

function core(current: DevicesDevice | undefined): DevicesCore {
  return new DevicesCore({
    // the session's device is never asked: the chain is this device's whatever the session
    device: unused,
    current: async () => current,
    target: {
      origin: "https://api.example.invalid",
      edgeOrigin: "https://edge.example.invalid",
      backendToken: unused,
      fetch: unused,
    },
    store: memoryStore(),
    platform: "macos",
    label: () => "MacBook Air",
    erase: unused,
  });
}

describe("where this device's chain says the Sylo lives", () => {
  it("is here where the chain names this very device: the computer that hosts", async () => {
    expect(await core(device(new Uint8Array(ME))).chainHome()).toBe("here");
  });

  it("is elsewhere where it names another device, and the cloud where it names none", async () => {
    expect(await core(device(OTHER)).chainHome()).toBe("elsewhere");
    expect(await core(device(null)).chainHome()).toBe("cloud");
  });

  it("is not known without a device here, or one that can't read it", async () => {
    expect(await core(undefined).chainHome()).toBeUndefined();
    expect(await core(device("unread")).chainHome()).toBeUndefined();
  });
});
