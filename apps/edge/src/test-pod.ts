// A person with a vault and the `logins` scope, and the pod copy of one of their logins as a full device makes it (crypto objects spec, rules 299 and 300), for the tests of the
// pod's side: the seal goes through the real crypto core, so the only place a fixture password is written is the device-side call that makes the copy.
import type { TapeMap } from "@sylo/crypto";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { PodLoginPutFrame } from "@sylo/protocol/client/frames";
import { TestPerson } from "./test-backend.ts";

/** The fixture login's password and username: tests search every log line and frame for them. */
export const FIXTURE_PASSWORD = "pod-fixture-password-4821-zq";
export const FIXTURE_USERNAME = "pod.fixture.user@example.com";

/** A person whose chain lists the scopes a pod copy needs: the vault the login lives in and `logins` the copy is sealed to. */
export function podPerson(): TestPerson {
  return new TestPerson(["connectors", "conversation", "core", "logins", "profile", "vault"]);
}

export interface PodCopyOptions {
  readonly origins?: readonly string[];
  readonly version?: number;
  readonly neverFill?: readonly string[];
  readonly password?: string;
  readonly username?: string;
  readonly fills?: "own" | "ask";
}

export interface PodCopy {
  readonly item: string;
  readonly version: number;
  readonly epoch: number;
  readonly domains: readonly string[];
  readonly sealed: Uint8Array;
  /** The frame a device puts it with. */
  readonly put: PodLoginPutFrame;
}

/** Seals a login into the vault as the device does, then makes its pod copy; throws where the core refuses (a login that is not `own`). */
export function podCopy(person: TestPerson, options: PodCopyOptions = {}, item: string | null = null): PodCopy {
  const version = options.version ?? 1;
  const ext: TapeMap = { fills: options.fills ?? "own" };
  const sealedItem = person.device.sealVaultItem({
    chain: person.chain,
    id: item,
    version,
    contents: {
      kind: "login",
      origins: options.origins ?? ["https://login.example.com"],
      username: options.username ?? FIXTURE_USERNAME,
      password: options.password ?? FIXTURE_PASSWORD,
      ext,
    },
    now: Date.now(),
  });
  if (!sealedItem.ok) {
    throw new Error(`the vault refused the login: ${sealedItem.code}`);
  }
  const copy = person.device.sealPodLogin({
    chain: person.chain,
    id: sealedItem.id,
    version,
    seen: null,
    envelope: sealedItem.envelope,
    neverFill: [...(options.neverFill ?? [])],
    at: Date.now(),
  });
  if (!copy.ok) {
    throw new Error(`the pod copy was refused: ${copy.code}`);
  }
  const epoch = person.current("logins").epoch;
  const put: PodLoginPutFrame = {
    type: "pod_login_put",
    item: sealedItem.id,
    version,
    epoch,
    domains: [...copy.domains],
    sealed: encodeBase64url(copy.sealed),
  };
  return { item: sealedItem.id, version, epoch, domains: copy.domains, sealed: copy.sealed, put };
}

/** The box's one-time key for a run (crypto objects spec, rule 125) and the fill id a request carries. */
export function fillKeyFor(person: TestPerson, run = "run-1") {
  const made = person.crypto.createFillKey({ run, start: encodeBase64url(new Uint8Array(16).fill(9)) });
  if (!made.ok) {
    throw new Error(`no fill key: ${made.code}`);
  }
  return { fillKey: made.fillKey, key: made.fillKey.key, run, fill: crypto.getRandomValues(new Uint8Array(16)) };
}
