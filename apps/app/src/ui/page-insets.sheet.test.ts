// A native sheet's own safe area starts from the sheet's insets (./page-insets `sheetMetrics`), so its page never draws a frame at the window's and jumps.
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({ Platform: { OS: "ios" }, useWindowDimensions: () => ({ width: 402, height: 874 }) }));
vi.mock("react-native-safe-area-context", () => ({ SafeAreaInsetsContext: {} }));

const { sheetMetrics } = await import("./page-insets");

const WINDOW = { top: 62, bottom: 34, left: 0, right: 0 };
const SIZE = { width: 402, height: 874 };

describe("what a sheet's safe area starts from", () => {
  it("has no top inset on iOS, where the sheet stands under the status bar, and keeps the rest", () => {
    expect(sheetMetrics(WINDOW, SIZE, "ios").insets).toEqual({ top: 0, bottom: 34, left: 0, right: 0 });
  });

  it("is the window's own on Android, where the sheet is a full window", () => {
    expect(sheetMetrics({ ...WINDOW, top: 24 }, SIZE, "android").insets).toEqual({ top: 24, bottom: 34, left: 0, right: 0 });
  });

  it("gives the window's size as the frame", () => {
    expect(sheetMetrics(WINDOW, SIZE, "ios").frame).toEqual({ x: 0, y: 0, width: 402, height: 874 });
  });
});
