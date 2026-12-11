// Doubles for `sylo call`'s tests: a phone line that answers as scripted and records what it was asked, a Transcendence envelope held in
// memory with rule 169's caps, and approvals that run the gate's row before any card, as the person's Sylo does.

import type { AutonomyLevel } from "@sylo/protocol/client/frames";
import type { ApprovedAction } from "../approval.ts";
import { CommandError } from "../command.ts";
import type { CommandLine } from "../command-line.ts";
import type {
  Approvals,
  CallDialled,
  CallPrepared,
  CallRefusal,
  CallSettings,
  CallView,
  PendingApproval,
  Phone,
  PlacedAction,
  Proposal,
  SyloContext,
} from "../context.ts";
import { type Coverage, type EnvelopeRow, type Envelopes, envelopeRow, PLACED_TWICE } from "../transcendence.ts";

export const SETTINGS: CallSettings = Object.freeze({ for: "Carla", voice: "sage", voicemail: "standard", hold: 5, record: true });

export interface FakePhone extends Phone {
  readonly prepared: { readonly to: string; readonly name: string }[];
  readonly refused: { readonly to: string; readonly name: string; readonly topic: string; readonly reason: CallRefusal }[];
  readonly dialled: { readonly id: string; readonly run: string; readonly members: ApprovedAction["members"]; readonly key: string }[];
}

export interface FakePhoneOptions {
  /** What `prepare` answers; a call that may go out, with a new id each time, when absent. */
  readonly prepare?: (request: { readonly to: string; readonly name: string }, count: number) => CallPrepared;
  /** What `dial` answers; dialled when absent. */
  readonly dial?: () => CallDialled;
  readonly settings?: CallSettings;
  readonly calls?: readonly CallView[];
}

export function fakePhone(options: FakePhoneOptions = {}): FakePhone {
  const phone: FakePhone = {
    prepared: [],
    refused: [],
    dialled: [],
    prepare: async (request) => {
      phone.prepared.push({ ...request });
      return (
        options.prepare?.(request, phone.prepared.length) ?? {
          ok: true,
          call: `call-${phone.prepared.length}`,
          to: "+14155550123",
          line: "fixed",
          settings: options.settings ?? SETTINGS,
        }
      );
    },
    refuse: async (card) => {
      phone.refused.push({ ...card });
    },
    dial: async (call, key) => {
      phone.dialled.push({ ...call, key });
      return options.dial?.() ?? { outcome: "dialled" };
    },
    get: async (id) => {
      const calls = options.calls ?? [];
      return id === undefined ? calls.at(-1) : calls.find((call) => call.id === id);
    },
  };
  return phone;
}

/** An envelope's call part (crypto objects spec, rule 166), with its defaults. */
export interface CallPart {
  readonly perDay: number;
  readonly minutes: number;
  readonly own: boolean;
  readonly share: boolean;
}

export const DEFAULT_PART: CallPart = Object.freeze({ perDay: 3, minutes: 10, own: false, share: false });

export interface MemoryEnvelopes extends Envelopes {
  /** Each use recorded, in order: the envelope's id and the call's. */
  readonly uses: { readonly envelope: string; readonly call: string }[];
}

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** The action object as these doubles encode it: its members as JSON, standing in for the core's canonical CBOR. */
export function encodeAction(proposal: Pick<Proposal, "kind" | "members" | "connection">): Uint8Array {
  return encoder.encode(JSON.stringify({ kind: proposal.kind, connection: proposal.connection, ...proposal.members }));
}

/**
 * An envelope held in memory, with `covers` written as rule 169 says, in its order: `line` (a number the person allowed), `own`, `share` (or
 * `callback`), `minutes`, `per_day`.
 * `moved` makes that many records find another use came in first.
 */
export function memoryEnvelopes(options: { readonly level?: AutonomyLevel; readonly part?: CallPart; readonly moved?: number } = {}): MemoryEnvelopes {
  let moved = options.moved ?? 0;
  const envelopes: MemoryEnvelopes = {
    uses: [],
    level: async () => options.level,
    current: async () => (options.part === undefined ? undefined : "envelope-1"),
    used: async (envelope) => envelopes.uses.filter((use) => use.envelope === envelope).length,
    covers: async (_envelope, action, used): Promise<Coverage> => {
      const part = options.part ?? DEFAULT_PART;
      const call = JSON.parse(decoder.decode(action)) as { line?: string; voice?: string; share?: unknown; callback?: unknown; minutes?: number };
      if (call.line === "allowed") {
        return { covers: false, why: "line" };
      }
      if (call.voice === "own" && !part.own) {
        return { covers: false, why: "own" };
      }
      if ((call.share !== undefined || call.callback !== undefined) && !part.share) {
        return { covers: false, why: "share" };
      }
      if ((call.minutes ?? 0) > part.minutes) {
        return { covers: false, why: "minutes" };
      }
      return used >= part.perDay ? { covers: false, why: "per_day" } : { covers: true };
    },
    record: async (envelope, call, used) => {
      if (envelopes.uses.some((use) => use.call === call)) {
        return "placed";
      }
      if (moved > 0) {
        moved--;
        envelopes.uses.push({ envelope, call: `${call}-elsewhere-${moved}` });
        return "moved";
      }
      if (used !== (await envelopes.used(envelope))) {
        return "moved";
      }
      envelopes.uses.push({ envelope, call });
      return "recorded";
    },
  };
  return envelopes;
}

export interface GateApprovals extends Approvals {
  /** Every proposal that opened a card, in order. */
  readonly carded: Proposal[];
  /** Every row the gate answered, in order. */
  readonly rows: EnvelopeRow[];
}

/**
 * Approvals as the person's Sylo makes them: the gate's row first, then a card, or for a placed call the second step at once through the
 * command line, with no card (rule 119). `outside` says whether the run was started by outside content.
 */
export function gateApprovals(
  line: CommandLine<SyloContext>,
  ctx: () => SyloContext,
  envelopes: Envelopes,
  options: { readonly outside?: boolean; readonly run?: string } = {},
): GateApprovals {
  const carded: Proposal[] = [];
  const rows: EnvelopeRow[] = [];
  return {
    carded,
    rows,
    propose: async (proposal, signal): Promise<PendingApproval | PlacedAction> => {
      const row = await envelopeRow(
        { kind: proposal.kind, connection: proposal.connection, encoded: encodeAction(proposal), outside: options.outside === true },
        envelopes,
      );
      rows.push(row);
      if (row.row === "twice") {
        throw new CommandError(PLACED_TWICE);
      }
      if (row.row === "card") {
        carded.push(proposal);
        return { cardId: `approval-${carded.length}` };
      }
      const action: ApprovedAction = { kind: proposal.kind, members: proposal.members, connection: proposal.connection, run: options.run ?? "turn-1" };
      const outcome = await line.carryOut(`${proposal.namespace} ${proposal.action}`, action, {
        ctx: ctx(),
        signal,
        idempotencyKey: `use-${row.envelope}-${proposal.connection}`,
      });
      return { placed: true, result: outcome.text };
    },
  };
}
