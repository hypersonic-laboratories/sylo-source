/**
 * A device's registration (backend API spec, rule 24): `put_device`'s body, its platform and, from 1.51, the version of its crypto core
 * (`SyloCrypto.coreVersion`). The version is what this device says about itself: another device of the account reads it in `get_devices`
 * (rule 25) only to see whether every device could follow a head an older core refuses, never to decide what anyone trusts. A core that says
 * none (a module built before it did) leaves the member out, as a build from before 1.51 does.
 */

/** The body `put_device` takes: `{ platform }`, with `core` when the core says its version. */
export function registrationBody(platform: string, core: number | undefined): string {
  return JSON.stringify(core === undefined ? { platform } : { platform, core });
}

/**
 * Sends a registration with the core's version, and once more without it when the backend refuses that body as invalid (status 400): a backend
 * from before 1.51 holds the body to `platform` alone, and the device must still register there. `send` proves and sends one body; `refusedBody`
 * says whether its answer is that refusal.
 */
export async function sendRegistration<T>(
  platform: string,
  core: number | undefined,
  send: (body: string) => Promise<T>,
  refusedBody: (answer: T) => boolean,
): Promise<T> {
  const answer = await send(registrationBody(platform, core));
  return core !== undefined && refusedBody(answer) ? send(registrationBody(platform, undefined)) : answer;
}
