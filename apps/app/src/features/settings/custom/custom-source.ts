/**
 * Where the custom connectors' screens get what they show and how they act: one small interface, two sources behind it (the signed-in session's
 * core in ./custom-core, and the sample data in ./custom-sample for the sample-data build and its dev states). The screens never ask which.
 */
import type { CustomCode, CustomLevel, CustomProposal, CustomServer } from "./custom-connectors";

export type CustomState = {
  /** `off`: this device can't connect custom servers · `loading`: the first read · `ready` · `unavailable`: the last read failed (the servers are the ones last read). */
  status: "off" | "loading" | "ready" | "unavailable";
  servers: readonly CustomServer[];
  /** Connections being removed, or whose removal was refused. */
  removals: Readonly<Record<string, "removing" | "failed">>;
};

export type ProbeEnd = { ok: true; proposal: CustomProposal } | { ok: false; code: CustomCode };
export type ConnectEnd = { kind: "connected"; server: string; tools: number } | { kind: "failed"; code: CustomCode };
/** Getting ready, the person on the server's sign-in page, or back from it with the connection being finished. */
export type ConnectPhase = "preparing" | "browser" | "connecting";
export type ConnectTarget = { proposalId: string } | { server: string };

export interface CustomSource {
  subscribe(listener: () => void): () => void;
  getState(): CustomState;
  /** The proposal an Add card in the chat names, while it stands (your Sylo told this device of it); nothing is connected by reading it. */
  proposed(proposalId: string): CustomProposal | undefined;
  /** Looks at an address and keeps a proposal; connects nothing. */
  probe(url: string, signal: AbortSignal): Promise<ProbeEnd>;
  /** Straight from the person's tap (the sign-in page is readied inside it). */
  connect(target: ConnectTarget, onPhase: (phase: ConnectPhase) => void): Promise<ConnectEnd>;
  /** Stops a connection that was started. */
  cancel(): void;
  disconnect(connection: string): Promise<boolean>;
  /** Removes every account of a server and its tools. */
  remove(server: string): Promise<boolean>;
  /** Absent where this build's Sylo can't change a connection's level from here. */
  setLevel?(connection: string, level: CustomLevel): Promise<boolean>;
  refresh(): Promise<void>;
}
