// The edge's words for the person's computers when one is a Windows PC: the job label and the refusals of a choice name it, and a Mac's are as they were.
import type { ListedHost } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { type MacRegistry, resolveMac, rowsOf } from "./mac-pick.ts";
import { jobLabel } from "./presence.ts";

const NOW = Date.UTC(2026, 10, 17, 12, 0, 0);

function registry(hosts: readonly (Pick<ListedHost, "hostId" | "platform" | "state"> & { readonly label?: string })[]): MacRegistry {
  return {
    listed: () => hosts.map(({ label: _, ...host }) => ({ ...host, since: NOW, linkedAt: NOW })),
    opsOf: (hostId) => (hosts.find((host) => host.hostId === hostId && host.state !== "offline") === undefined ? undefined : new Set(["look"])),
    labelOf: (hostId) => hosts.find((host) => host.hostId === hostId)?.label,
  };
}

function refusalOf(rows: ReturnType<typeof rowsOf>, ref: string): unknown {
  try {
    resolveMac(rows, ref);
  } catch (error) {
    return error;
  }
  throw new Error("resolved");
}

describe("a job on the person's computer", () => {
  it("is working on their PC or computer, and on their Mac as it was", () => {
    expect(jobLabel({ namespace: "mac", action: "click" }, "PC")).toBe("Working on your PC");
    expect(jobLabel({ namespace: "mac", action: "click" }, "computer")).toBe("Working on your computer");
    expect(jobLabel({ namespace: "mac", action: "click" })).toBe("Working on your Mac");
    expect(jobLabel({ namespace: "web", action: "search" }, "PC")).toBe("Searching the web");
  });
});

describe("choosing among the person's computers", () => {
  it("lists a PC with its platform and a Mac as it was", () => {
    const rows = rowsOf(
      registry([
        { hostId: "pc-a", platform: "windows", state: "ready", label: "Den PC" },
        { hostId: "mac-a", platform: "macos", state: "ready", label: "Bison" },
      ]),
      undefined,
      undefined,
    );
    expect(rows.map((row) => row.view.platform)).toEqual(["windows", undefined]);
  });

  it("names a PC in the refusals of a choice it can't make, a Mac and a PC together their computers", () => {
    const pcs = rowsOf(registry([{ hostId: "pc-a", platform: "windows", state: "offline" }]), undefined, undefined);
    expect(refusalOf(pcs, "Kitchen")).toMatchObject({
      error: { message: "No PC matches that.", hint: "sylo mac status lists each PC with its id: choose by id." },
    });
    expect(refusalOf(pcs, "pc-a")).toMatchObject({
      error: { message: "That PC isn't connected right now.", hint: "sylo mac status says which PCs are online." },
    });
    expect(refusalOf(pcs, "this pc")).toMatchObject({ error: { message: "It isn't known which PC this conversation is coming from." } });
    const both = rowsOf(
      registry([
        { hostId: "pc-a", platform: "windows", state: "ready", label: "Den" },
        { hostId: "mac-a", platform: "macos", state: "ready", label: "Den" },
      ]),
      undefined,
      undefined,
    );
    expect(refusalOf(both, "Den")).toMatchObject({ error: { message: "More than one of the person's computers matches that." } });
    const macs = rowsOf(registry([{ hostId: "mac-a", platform: "macos", state: "offline" }]), undefined, undefined);
    expect(refusalOf(macs, "Kitchen")).toMatchObject({ error: { message: "No Mac matches that." } });
  });

  it("takes this PC or my PC as the computer the message came from where a PC is linked, and for Macs alone matches them as a name, as before", () => {
    const rows = rowsOf(registry([{ hostId: "pc-a", platform: "windows", state: "ready", label: "Den PC" }]), undefined, "pc-a");
    expect(resolveMac(rows, "this PC").id).toBe("pc-a");
    expect(resolveMac(rows, "my pc").id).toBe("pc-a");
    const macs = rowsOf(registry([{ hostId: "mac-a", platform: "macos", state: "ready", label: "Bison" }]), undefined, "mac-a");
    expect(refusalOf(macs, "this pc")).toMatchObject({ error: { message: "No Mac matches that." } });
    expect(refusalOf(macs, "my pc")).toMatchObject({ error: { message: "No Mac matches that." } });
    expect(resolveMac(macs, "this mac").id).toBe("mac-a");
  });
});
