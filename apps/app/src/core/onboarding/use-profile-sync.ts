import type { Hooks, Rest } from "../../session/host.ts";
import { reactHooks } from "../../session/react-hooks.ts";
import type { ChatStore } from "../chat/store.ts";
import { syloProfile as syloProfileOf } from "../chat/use-chat.ts";
import { heard, type KnownProfile, personOnly } from "./profile.ts";

/**
 * Keeps this device's idea of your Sylo's name and character, and what it calls the person, in step with what your Sylo holds: what it says it holds becomes `known`, through
 * `onKnown`, unless a change made here still waits; and a change that waits goes to your Sylo on each connection until it shows it (rule 51).
 */
export function profileSync(
  h: Hooks,
  chat: ChatStore | undefined,
  known: KnownProfile | undefined,
  onKnown: (known: KnownProfile) => void,
  onPerson?: (personName: string) => void,
): void {
  const syloProfile = syloProfileOf(h, chat);
  h.effect(() => {
    if (syloProfile === undefined) {
      return;
    }
    // A name said in chat before the Sylo was named: your Sylo holds no name or look yet, so the profile is not made, and only what to call the person is taken.
    const person = personOnly(syloProfile);
    if (person !== undefined) {
      onPerson?.(person);
      return;
    }
    const next = heard(known, syloProfile);
    if (next !== known) {
      onKnown(next);
    }
  }, [syloProfile, known, onKnown, onPerson]);
  const wanted = known?.isHeld === false ? known : undefined;
  h.effect(() => {
    if (chat !== undefined && wanted !== undefined) {
      chat.setProfile(wanted);
    }
  }, [chat, wanted]);
}

export const useProfileSync = (...rest: Rest<typeof profileSync>): ReturnType<typeof profileSync> => profileSync(reactHooks, ...rest);
