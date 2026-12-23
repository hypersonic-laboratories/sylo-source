// "Leave this server" under the sign-in heading (./ask-leave.ts): a phone asks in the system's alert as it always did; the desktop window, whose web build
// has no alert, opens the server screen on its leave step. And the sign-in screen's label is wired through it.
import type { AlertButton } from "react-native";
import { describe, expect, it, vi } from "vitest";
import { askLeave } from "./ask-leave.ts";
import { SERVER_WORDS } from "./words.ts";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: URL, encoding: "utf8"): string };

function ports(inWindow: boolean) {
  const alerts: [string, string, AlertButton[]][] = [];
  const openStep = vi.fn();
  const leave = vi.fn();
  return { alerts, openStep, leave, ask: () => askLeave({ inWindow, alert: (...asked) => void alerts.push(asked), openStep, leave }) };
}

describe("the label's Leave", () => {
  // Breaks if a phone's Leave asks any other way: the phones keep the system's alert, its words and its buttons, call for call
  it("asks on a phone in the system's alert, with its words and buttons, and leaves only on its Leave", () => {
    const phone = ports(false);
    phone.ask();
    expect(phone.alerts).toEqual([
      [
        SERVER_WORDS.leaveTitle,
        SERVER_WORDS.leaveWarning,
        [
          { text: SERVER_WORDS.cancel, style: "cancel" },
          { text: SERVER_WORDS.leaveConfirm, style: "destructive", onPress: phone.leave },
        ],
      ],
    ]);
    expect(phone.openStep).not.toHaveBeenCalled();
    expect(phone.leave).not.toHaveBeenCalled();
    phone.alerts[0]?.[2][1]?.onPress?.();
    expect(phone.leave).toHaveBeenCalledTimes(1);
  });

  // Breaks if the window's Leave goes through the system's alert, which the web build draws nowhere: the press would do nothing
  it("opens the server screen's leave step in the desktop window, and asks no alert", () => {
    const window = ports(true);
    window.ask();
    expect(window.openStep).toHaveBeenCalledTimes(1);
    expect(window.alerts).toEqual([]);
    expect(window.leave).not.toHaveBeenCalled();
  });

  it("is what the sign-in screen's label calls, with the window's own fact and the system's alert", () => {
    const screen = fs.readFileSync(new URL("../../../screens/(onboarding)/sign-in.tsx", import.meta.url), "utf8");
    expect(screen).toContain("askLeave({");
    expect(screen).toContain("inWindow: inDesktopWindow(),");
    expect(screen).toContain("alert: (title, message, buttons) => Alert.alert(title, message, buttons),");
    expect(screen).toContain('openStep: () => toServer("leave"),');
    // and nothing else on the label asks the system's alert
    expect(screen.match(/Alert\.alert\(SERVER_WORDS\.leaveTitle/g)).toBeNull();
  });
});
