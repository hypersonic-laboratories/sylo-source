import { useMemo } from "react";

import { type ComputerNames, computerNames } from "./computer-names.ts";
import type { ListedDevice } from "./devices-core.ts";

/** The names of the person's computers, from the device list the session reads (undefined while there is none): stable while the names are. */
export function useComputerNames(devices: readonly Pick<ListedDevice, "machine" | "label">[] | undefined): ComputerNames {
  const key = devices === undefined ? "" : JSON.stringify(devices.map(({ machine, label }) => [machine, label]));
  // `key` is the content of `devices`: a new array that holds the same names changes nothing
  return useMemo(() => computerNames(devices ?? []), [key]);
}
