// Which computer this window runs on, as the Mac's app told it (`HandsState.machine`, client protocol rule 825): said in `hello.client` (rule 824) so that
// when the person has several Macs, "this computer" in the words a turn is given is the one they are typing on, not a guess.
import { machineMark } from "@sylo/protocol/client/frames";

let machine: string | undefined;
const listeners = new Set<() => void>();

/** The computer this window runs on, once its Mac said. A change after the chat connected is told to the chat, which says it in a new `hello`. */
export function noteMachine(id: string | undefined): void {
  if (id === machine) {
    return;
  }
  machine = id;
  for (const listener of [...listeners]) {
    listener();
  }
}

/** `hello.client`'s mark for this computer: none until it is known, or on a phone or the web. */
export function thisMachineMark(): string {
  return machineMark(machine);
}

/** Calls `listener` when the computer this window runs on becomes known or changes; returns how to stop. */
export function onMachine(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** The computer this window runs on, once its Mac said; undefined on a phone, the web, or before then. */
export function thisMachine(): string | undefined {
  return machine;
}
