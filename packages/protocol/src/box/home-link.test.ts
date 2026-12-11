import { describe, expect, it } from "vitest";
import { afterChannelEnd, channelAdmit, channelHello, GRANT_ENDED, linkReached, linkWhere } from "./home-link.ts";

describe("the person's own Chrome on a home channel", () => {
  it("tells a relay from a Sylo in the cloud by the subprotocol the edge answered", () => {
    expect(linkReached("sylo.host.chrome")).toBe("cloud");
    expect(linkReached("sylo")).toBe("relay");
    expect(linkReached("sylo.host")).toBeUndefined();
    expect(linkReached("")).toBeUndefined();
  });

  it("refuses a Sylo in the cloud while its chain names a home, and reads heads at a relay while it names none", () => {
    expect(linkWhere("cloud", false)).toBe("go");
    expect(linkWhere("cloud", true)).toBe("home_only");
    expect(linkWhere("relay", true)).toBe("go");
    expect(linkWhere("relay", false)).toBe("read_heads");
  });

  it("forgets its link only when the grant ended, and opens a new channel as each other end asks", () => {
    expect(afterChannelEnd(GRANT_ENDED)).toBe("forget");
    expect(afterChannelEnd("refused")).toBe("read_heads");
    expect(afterChannelEnd("restarting")).toBe("now");
    expect(afterChannelEnd("home_restarted")).toBe("now");
    for (const reason of ["ended", "home_offline", "too_many_channels", "over_limit", "something_new"]) {
      expect(afterChannelEnd(reason)).toBe("later");
    }
  });

  it("spells the inner hello with its grant and nothing of a session", () => {
    expect(JSON.parse(channelHello({ grant: "AAEC", minor: 140, client: "sylo-chrome/1.0" }))).toEqual({
      v: 1,
      type: "hello",
      minor: 140,
      afterSeq: 0,
      client: "sylo-chrome/1.0",
      grant: "AAEC",
    });
  });

  it("spells the channel's box_admit with no secret, grant or proof, and only the members given", () => {
    const hostId = "h".repeat(43);
    const start = "s".repeat(22);
    expect(JSON.parse(channelAdmit({ hostId, start }))).toEqual({ v: 1, type: "box_admit", hostId, start });
    const full = JSON.parse(channelAdmit({ hostId, start, machine: "m1", views: [], windows: ["w1"], calls: true }));
    expect(full).toEqual({ v: 1, type: "box_admit", hostId, start, machine: "m1", views: [], windows: ["w1"], calls: true });
    expect(Object.keys(full)).not.toContain("grant");
    expect(Object.keys(full)).not.toContain("proof");
    expect(Object.keys(full)).not.toContain("secret");
  });
});
