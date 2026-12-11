// The scripted Mac's picture has to be one a render can tell from a failed decode: a flat 2x2 tile showed as a grey square in the thread and the lightbox.
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ AppState: { addEventListener: () => ({ remove: () => undefined }) }, Platform: { OS: "ios" } }));
vi.mock("expo-router", () => ({ router: { setParams: () => undefined, replace: () => undefined } }));

import { PNG } from "./devMac";
import { isDrawnDataUrl } from "./wire";

describe("the scripted picture", () => {
  it("is an allowlisted inline PNG at a real size", () => {
    expect(isDrawnDataUrl(PNG)).toBe(true);
    const bytes = Uint8Array.from(atob(PNG.split(",")[1] ?? ""), (c) => c.charCodeAt(0));
    const view = new DataView(bytes.buffer);
    expect(view.getUint32(16)).toBeGreaterThanOrEqual(64);
    expect(view.getUint32(20)).toBeGreaterThanOrEqual(64);
  });
});
