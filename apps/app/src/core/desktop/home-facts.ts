// What the desktop app says of this computer for holding your Sylo (apps/desktop/src-tauri/src/native.rs `home/facts`, home/hosting.rs):
// whether it is a Mac, its macOS version or on a PC its Windows build, whether its keys are made in secure hardware (a Secure Enclave or a TPM), and whether
// the build is a release channel's with its runtime and backend. Read once, synchronously, through the app's own scheme; nothing of the person's. Anything
// it doesn't recognise is no answer, which offers no computer.
import type { Door } from "./native-door.ts";

/** This computer and build, as the desktop app tells them. */
export interface HostFacts {
  readonly mac: boolean;
  /** The system's major version, 0 when it isn't a Mac. */
  readonly macos: number;
  /** Windows' build number, on a PC that says so. */
  readonly windows?: number;
  /** Keys made here live in secure hardware. */
  readonly hardware: boolean;
  /** A release channel's build, with its runtime component and its backend; on Windows, a developer's build that stands in for one. */
  readonly channel: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The computers that can hold your Sylo, as the words name each: a Mac, or a PC (Windows). */
export type ComputerSystem = "mac" | "pc";

/** Which of them this computer is, from its app's facts; undefined for any other (Linux) or no answer. */
export function systemOf(facts: HostFacts | undefined): ComputerSystem | undefined {
  if (facts?.mac === true) {
    return "mac";
  }
  return facts?.windows === undefined ? undefined : "pc";
}

/** The facts as the app answered them, or undefined for an answer that doesn't read. */
export function readHostFacts(value: unknown): HostFacts | undefined {
  if (!isRecord(value) || typeof value.mac !== "boolean") {
    return undefined;
  }
  if (!value.mac && value.windows === undefined) {
    return { mac: false, macos: 0, hardware: false, channel: false };
  }
  const { hardware, channel } = value;
  const version = value.mac ? value.macos : value.windows;
  if (typeof version !== "number" || !Number.isSafeInteger(version) || version < 0 || typeof hardware !== "boolean" || typeof channel !== "boolean") {
    return undefined;
  }
  return value.mac ? { mac: true, macos: version, hardware, channel } : { mac: false, macos: 0, windows: version, hardware, channel };
}

/** Asks the app through `door`; undefined with no door (a browser tab, a phone) or when it can't answer. */
export function askHostFacts(door: Door | undefined): HostFacts | undefined {
  if (door === undefined) {
    return undefined;
  }
  try {
    const answer = door("home/facts", "{}");
    return answer.status === 200 ? readHostFacts(JSON.parse(answer.text)) : undefined;
  } catch {
    // An answer that isn't JSON, or a request the web view refused: no answer.
    return undefined;
  }
}
