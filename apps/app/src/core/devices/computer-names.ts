// What a computer is called, everywhere it is named: the label of the device record that runs on it (the person's own word, and their rename), found
// by the computer's `machine` (client protocol, rule 825), and only when no record says it, what the computer says of itself (the name from System
// Settings, which its host reports while it is connected). One rule for every screen, so a rename shows in Devices, in the Computers tab, in the
// sidebar and in a sentence alike. Pure, no imports of React: `use-computer-names.ts` is the hook.
import { isDesktopDefaultName, tidyLabel } from "../pairing/model-name.ts";
import type { ListedDevice } from "./devices-core.ts";

/** What each computer is called, by its `machine`: the record label of a device that says it runs there. */
export type ComputerNames = ReadonlyMap<string, string>;

/** The names the person gave: a device record's label for each `machine` a device of the account says. The first device to say a machine names it. */
export function computerNames(devices: readonly Pick<ListedDevice, "machine" | "label">[]): ComputerNames {
  const names = new Map<string, string>();
  for (const { machine, label } of devices) {
    const named = label === undefined ? undefined : tidyLabel(label);
    // the app's own default for itself ("Sylo on Mac") is no one's name for the computer: only a label the person gave counts
    if (machine !== undefined && named !== undefined && named !== "" && !isDesktopDefaultName(named) && !names.has(machine)) {
      names.set(machine, named);
    }
  }
  return names;
}

/** The name for a computer: its record's label when a device says it runs there, else what it says of itself (`own`), else undefined. */
export function nameOfComputer(machine: string | undefined, own: string | undefined, names: ComputerNames | undefined): string | undefined {
  return (machine === undefined ? undefined : names?.get(machine)) ?? own;
}
