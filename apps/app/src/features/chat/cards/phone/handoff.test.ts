// The Text and Call cards hand a `sms:` or `tel:` link to the device through the one opener (core/links), so the desktop app's window, which cannot navigate to
// either address itself, hands it to the system.
import { describe, expect, it, vi } from "vitest";

const opener = vi.hoisted(() => ({ openSystem: vi.fn<(url: string) => Promise<boolean>>() }));
vi.mock("@/core/links/open-url", () => opener);
vi.mock("react-native", () => ({ Platform: { OS: "ios" } }));
vi.mock("@/core/platform/device-clipboard", () => ({ writeDeviceClipboard: async () => true }));

import { openLink, smsLink, telLink } from "./handoff";

describe("handing a text or a call to the phone", () => {
  it("opens the link through the one opener and says what it said", async () => {
    opener.openSystem.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const text = smsLink("+15555550100", "Running late");
    expect(await openLink(text)).toBe(true);
    expect(await openLink(telLink("+15555550100"))).toBe(false);
    expect(opener.openSystem.mock.calls.map(([url]) => url)).toEqual([text, "tel:+15555550100"]);
    expect(text.startsWith("sms:+15555550100")).toBe(true);
  });
});
