/**
 * Asking your Sylo for its greeting (client protocol, rules 213 to 221): on the device where the person has just set their Sylo up, once
 * onboarding is over and the chat's connection takes it, at most once a connection, until your Sylo says none will ever come of asking.
 * The greeting itself shows as any reply does: the typing dots while your Sylo writes, then its message. Nothing here draws.
 *
 *   const unlink = linkGreeting(chat);   // session/SessionBridge.tsx, for as long as the connection lives
 *
 * Your Sylo decides who is greeted, once per person: this only decides when this device asks. A device that never walked the guide (an
 * existing tester's, a second device, a reinstall) never asks, and an older Sylo is never asked (`takesGreeting`).
 */
import type { GreetingEvent } from "@/core/chat/store";
import { newId } from "@/core/platform/random";
import { useSession } from "@/session/session";
import { greetingDue, greetingSettled, onboardingOver, useOnboarding } from "@/state/onboarding";

/** What the link reads of the chat's connection. */
export interface GreetingChat {
  readonly takesGreeting: boolean;
  greet(opId: string): void;
  subscribe(listener: () => void): () => void;
  onGreeting(listener: (event: GreetingEvent) => void): () => void;
}

/** What the link reads of this device. */
export interface GreetingDevice {
  /** The greeting is to be asked for here: since the guide ended on this device, for a day at most. */
  due(): boolean;
  /** Onboarding is over here: the person is in the app, Chat first. */
  over(): boolean;
  /** Your Sylo said none will come of asking. */
  settled(): void;
  /** Calls `listener` whenever what `due` or `over` read may have changed. */
  watch(listener: () => void): () => void;
  newId(): string;
}

/** The codes after which no greeting will ever come of asking (rule 215): one was written, or this person is not new. */
const FINAL = new Set(["not_new", "greeted"]);

/** Whether an answer settles the greeting for this device: a refusal that says none will come. Anything else is asked again next time. */
export function settles(event: GreetingEvent): boolean {
  return event.outcome === "refused" && event.code !== undefined && FINAL.has(event.code);
}

const THIS_DEVICE: GreetingDevice = {
  due: () => greetingDue(),
  over: onboardingOver,
  settled: greetingSettled,
  watch: (listener) => {
    const stops = [useOnboarding.subscribe(listener), useSession.subscribe(listener)];
    return () => {
      for (const stop of stops) stop();
    };
  },
  newId,
};

/** Asks `chat` for the greeting when it is due here; returns the unlink. */
export function linkGreeting(chat: GreetingChat, device: GreetingDevice = THIS_DEVICE): () => void {
  // asked on this connection: a reconnect asks again while it is due, and your Sylo answers under_way or not_new, never a second greeting
  let asked = false;
  const check = () => {
    if (!chat.takesGreeting) {
      asked = false;
      return;
    }
    if (asked || !device.due() || !device.over()) return;
    asked = true;
    chat.greet(device.newId());
  };
  const stops = [
    chat.subscribe(check),
    device.watch(check),
    chat.onGreeting((event) => {
      if (settles(event)) device.settled();
    }),
  ];
  check();
  return () => {
    for (const stop of stops) stop();
  };
}
