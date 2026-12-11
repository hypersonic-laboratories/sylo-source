/**
 * The Mac's host link follows its device through a key move (the sign-in program's F1). A host link is made under one device and the edge
 * pins it to that device's proofs for good, so when this Mac's device moves to hardware keys the link has to be made again under the new
 * one. The host does the part only it can (a fresh link, no question, the same account: `hands_relink`); this file decides when, and it is the
 * only place that does.
 *
 *   const follow = followMove({ hands, ... });
 *   await follow.check(state);        // on every change of the hands state, the chat's hosts list or the device
 *   await follow.followed();          // for the retire step of the move: has the link caught up?
 *
 * What it does, from what the host says (`state.link`), what your Sylo lists (`hosts`), and what the device says of its move (`moving`):
 *
 * - Move: the Mac is linked, and its link was made under another device (`other`), or before the host recorded devices (`unknown`) while this
 *   device is the result of a move that is not finished. If your Sylo still lists that host, the link is made again and the old host is
 *   forgotten on your Sylo. If it doesn't list it, the person (or a device's removal) ended that link, and the Mac lets go of it; nothing
 *   links again.
 * - Recovery (a Mac a build before this one already unlinked, because its refused proof was taken for a removal): the Mac is not linked, this
 *   device is the result of a move whose note the device itself backs, and your Sylo still lists a host of this computer's system (a Mac's,
 *   or on a PC a PC's: `platform`) with a computer id. The host
 *   links again only for the computer that is its own and for its own account; the old record is forgotten. Never when the person unlinked
 *   since the move began (`leftAt`).
 *
 * Everything is decided from a hosts list this session received (`hosts()` is undefined until it has): an empty list your Sylo never sent is
 * never read as "removed". One run at a time, and a run does not repeat for the same inputs, so a refusal waits for the next change.
 */
import type { ListedHost } from "@sylo/protocol/client/frames";
import type { Answer, HandsState, HostDevice, RelinkTarget } from "@/core/desktop/hands-commands";

/** What the device says of its move: whether the device it replaced is still to be removed, and when the move began (only if the device backs the note). */
export interface Moving {
  readonly retiring: boolean;
  readonly at: number | undefined;
}

export type HostDeviceNow = HostDevice & { readonly moving?: Moving };

export interface FollowDeps {
  readonly hands: {
    relink(token: string, device: HostDevice, target: RelinkTarget): Promise<Answer<{ readonly replaced: string | undefined }>>;
    unlink(): Promise<Answer>;
  };
  /** The session's edge tokens, asked for at each use: undefined while nobody is signed in. */
  readonly token: () => (() => Promise<string>) | undefined;
  /** The device this Mac signs as now, with what it says of its move: undefined where there is none. */
  readonly device: () => (() => Promise<HostDeviceNow | undefined>) | undefined;
  /** The hosts your Sylo listed this session, or undefined until a list arrived: the chat has synced. Never an empty stand-in. */
  readonly hosts: () => readonly ListedHost[] | undefined;
  /** Unlinks the host on your Sylo (`forget_host`). */
  readonly forgetHost: (hostId: string) => void;
  /** When the person last unlinked this Mac here, or undefined. */
  readonly leftAt: () => number | undefined;
  /** The platform this computer's own host says (`macos` when not given): only records of that system can be this computer's. */
  readonly platform?: string;
  /** Reads the host's state again after something changed it. */
  readonly refresh: () => Promise<unknown>;
}

/** What to do about the link. */
export type Decision =
  | { readonly kind: "none" }
  /** Make the link again under the device the page names now, replacing the host `replaces`. */
  | { readonly kind: "relink"; readonly replaces: string }
  /** Your Sylo no longer lists the link: let go of it here too. */
  | { readonly kind: "unlink" }
  /** The Mac holds no link and your Sylo lists its old one: ask the host to link again for each computer id named (it takes its own). */
  | { readonly kind: "recover"; readonly machines: readonly string[] };

const NONE: Decision = { kind: "none" };

/** The hosts of `platform` your Sylo lists that name a computer, once each, the ones that are not online first. */
function machinesOf(hosts: readonly ListedHost[], platform: string): string[] {
  const named = hosts.filter((host) => host.platform === platform && host.machine !== undefined);
  const ordered = [...named.filter((host) => host.state === "offline"), ...named.filter((host) => host.state !== "offline")];
  return [...new Set(ordered.map((host) => host.machine).filter((machine): machine is string => machine !== undefined))];
}

/**
 * The single decision. Pure: from the host's state, the hosts list received this session (undefined: none yet), the device's move, when
 * the person last unlinked, and the system this computer is (`platform`). Nothing is decided without a state with hands and a list.
 */
export function decide(
  state: HandsState | undefined,
  hosts: readonly ListedHost[] | undefined,
  moving: Moving | undefined,
  leftAt: number | undefined,
  platform = "macos",
): Decision {
  if (state === undefined || hosts === undefined) {
    return NONE;
  }
  const retiring = moving?.retiring === true;
  if (state.linked && state.link !== undefined) {
    const { hostId, made } = state.link;
    if (made === "other" || (made === "unknown" && retiring)) {
      return hosts.some((host) => host.hostId === hostId) ? { kind: "relink", replaces: hostId } : { kind: "unlink" };
    }
    return NONE;
  }
  if (state.linked || !retiring || moving?.at === undefined || (leftAt !== undefined && leftAt >= moving.at)) {
    return NONE;
  }
  const machines = machinesOf(hosts, platform);
  return machines.length === 0 ? NONE : { kind: "recover", machines };
}

export interface FollowMove {
  /** Looks at the host's state (undefined: this window has no hands) and does what it calls for, once. */
  check(state: HandsState | undefined): Promise<void>;
  /**
   * Whether the retire step of the move may remove the device it replaced: true where there are no hands, or the link has caught up. False
   * while the link is still made under that device, or while the page can't tell yet (the host, or the hosts list, hasn't spoken).
   */
  followed(): Promise<boolean>;
}

export function followMove(deps: FollowDeps): FollowMove {
  // The newest state to look at, while a run is under way: a change during a run is looked at once the run is over, never beside it.
  let pending: { readonly state: HandsState | undefined } | undefined;
  // The newest state the host gave, for the retire step.
  let seen: { readonly state: HandsState | undefined } | undefined;
  let running = false;
  let lastActedOn: string | undefined;
  // The computer ids the host said are not its own (`not_this_mac`): for good, as the id this Mac keeps for its account never changes. A recovery
  // left with only these to try holds the move's retire step no longer.
  const notThisMac = new Set<string>();
  const platform = deps.platform ?? "macos";

  const moving = async (): Promise<{ readonly device: HostDeviceNow | undefined; readonly moving: Moving | undefined }> => {
    try {
      const device = await deps.device()?.();
      return { device, moving: device?.moving };
    } catch {
      return { device: undefined, moving: undefined };
    }
  };

  const relinkFor = async (token: string, device: HostDeviceNow, target: RelinkTarget): Promise<Answer<{ readonly replaced: string | undefined }>> => {
    try {
      return await deps.hands.relink(token, { tag: device.tag, head: device.head, ...(device.heads === undefined ? {} : { heads: device.heads }) }, target);
    } catch {
      return { ok: false, code: "unavailable" };
    }
  };

  const act = async (decision: Decision, device: HostDeviceNow | undefined): Promise<void> => {
    if (decision.kind === "unlink") {
      await deps.hands.unlink();
      await deps.refresh();
      return;
    }
    if (decision.kind === "none" || device === undefined) {
      return;
    }
    const source = deps.token();
    const token = await source?.().catch(() => undefined);
    if (token === undefined || deps.token() !== source) {
      return;
    }
    if (decision.kind === "relink") {
      const answer = await relinkFor(token, device, { replaces: decision.replaces });
      if (answer.ok) {
        // The old host leaves your Sylo's list: idempotent, as the host's own `host_leave` may have taken it already.
        deps.forgetHost(answer.replaced ?? decision.replaces);
      }
      await deps.refresh();
      return;
    }
    for (const machine of decision.machines) {
      const answer = await relinkFor(token, device, { machine });
      if (!answer.ok && answer.code === "not_this_mac") {
        notThisMac.add(machine);
      }
      if (answer.ok) {
        // The Mac's old records on your Sylo: the host that was forgotten here, listed offline, and any other of this computer's.
        for (const host of deps.hosts() ?? []) {
          if (host.platform === platform && host.machine === machine && host.state === "offline") {
            deps.forgetHost(host.hostId);
          }
        }
        break;
      }
    }
    await deps.refresh();
  };

  const run = async (): Promise<void> => {
    while (pending !== undefined) {
      const { state } = pending;
      pending = undefined;
      const hosts = deps.hosts();
      const { device, moving: move } = await moving();
      const decision = decide(state, hosts, move, deps.leftAt(), platform);
      if (decision.kind === "none") {
        continue;
      }
      // The same inputs have been acted on already: whatever came of it, nothing more is done until one of them changes.
      const signature = JSON.stringify([decision, state?.link, move, deps.leftAt()]);
      if (signature === lastActedOn) {
        continue;
      }
      lastActedOn = signature;
      await act(decision, device).catch(() => undefined);
    }
  };

  return {
    check: async (state) => {
      seen = { state };
      pending = { state };
      if (running) {
        return;
      }
      running = true;
      try {
        await run();
      } finally {
        running = false;
      }
    },
    followed: async () => {
      // The host hasn't been read yet: nothing can be said, and the retire step waits (up to its cap).
      if (seen === undefined) {
        return false;
      }
      // No hands in this window: no host to wait for.
      if (seen.state === undefined) {
        return true;
      }
      const hosts = deps.hosts();
      if (hosts === undefined) {
        return false;
      }
      const { moving: move } = await moving();
      const decision = decide(seen.state, hosts, move, deps.leftAt(), platform);
      // A Mac with no link holds the retire step only while one of the computers listed may still be its own: once the host said none is, there
      // is no link to wait for, and the device it replaced goes now rather than after a week.
      if (decision.kind === "recover") {
        return decision.machines.every((machine) => notThisMac.has(machine));
      }
      return decision.kind === "none" || decision.kind === "unlink";
    },
  };
}
