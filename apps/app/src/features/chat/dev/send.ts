/**
 * Dev states for the foot under a message that did not go (/chat?state=send-states): one your Sylo refused ("Not sent. Send again"), and one
 * still on its way past 15 s ("Still sending. Try now"), on the sample chat. Headless verification only.
 */
import { type UserItem, useChat } from "../store";
import type { DevStates, LabRoute } from "./types";

function row(id: string, text: string, at: number, delivery: UserItem["delivery"]): UserItem {
  return { kind: "user", id, text, at, delivery };
}

export const DEV: DevStates = {
  "send-states": () => {
    const now = Date.now();
    useChat.setState((s) => ({
      items: [
        ...s.items,
        row("dev-send-1", "Can you move my dentist appointment to Thursday morning?", now - 120_000, "not_sent"),
        row("dev-send-2", "And tell Mira I will be ten minutes late.", now - 40_000, "sending"),
      ],
    }));
  },
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=send-states", label: "send · one your Sylo refused (Send again), one still on its way past 15 s (Try now)" },
];
