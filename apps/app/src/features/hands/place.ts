/**
 * The menu bar's line for where the Sylo lives. The host knows Cloud and This Computer from the head it checked itself; the name of another
 * computer only the device list has, so the window tells the host what the person calls the computer the chain names as the home
 * (./usePlace.ts). The host shows that name only when its own head names the same computer, so a wrong or late name shows nothing.
 */
import { shortName } from "../onboarding/where/route.ts";

/** What to tell the host: the home computer's id and its name from the device list, or nothing while either is unknown or it is this computer. */
export function homePlace(
  device: string | undefined,
  devices: readonly { readonly id: string; readonly name: string; readonly isThis: boolean }[],
): { readonly device: string; readonly name: string } | undefined {
  if (device === undefined) return undefined;
  const listed = devices.find((each) => each.id === device);
  if (listed === undefined || listed.isThis) return undefined;
  const name = shortName(listed.name);
  return name === "" ? undefined : { device, name };
}
