/**
 * The signed-in session's custom connectors (connectors spec, "Custom connectors"; client protocol, capability `custom_connectors`). It probes an address,
 * connects only from the person's tap and opens the server's sign-in page only after this build's own check of the URL (`check`, the contract's
 * `checkCustomConsent`): the page's host must be the one the Review step showed, and the code can only come back to our own callback.
 */
import { t } from "@lingui/core/macro";
import type { PermissionsAsk, PermissionsSigned } from "@/core/connect/accounts";
import type { ConsentBrowser } from "@/core/connect/connect-core";
import { type CustomCode, type CustomLevel, type CustomProposal, type CustomServer, plain, TITLE_CUT } from "./custom-connectors";
import type { ConnectEnd, ConnectPhase, ConnectTarget, CustomSource, CustomState, ProbeEnd } from "./custom-source";

/** What your Sylo says back (the contract's frames); `connectId` and `probeId` are the ids this device sent. */
export type CustomEvent =
  | { kind: "custom_proposed"; probeId?: string; proposal: CustomProposal }
  | { kind: "custom_failed"; probeId: string; code: string }
  | { kind: "custom_consent"; connectId: string; url: string; expires: number }
  | { kind: "account_result"; connectId: string; outcome: string; code?: string; connection?: string }
  | { kind: "account_not_sent"; connectId: string }
  | { kind: "permissions_result"; requestId: string; outcome: string; code?: string }
  | { kind: "permissions_not_sent"; requestId: string };

export interface CustomChat {
  /** Your Sylo speaks `custom_connectors` and this account may use it. */
  readonly takesCustom: boolean;
  customProbe(probeId: string, url: string): void;
  customConnect(connectId: string, returnTo: "web" | "native", target: ConnectTarget): void;
  cancelConnect?(connectId: string): void;
  disconnectAccount(connectId: string, connection: string): void;
  /** Lowers or sets a connection's level through `connector_permissions`; absent where this Sylo takes none. */
  changePermissions?(
    requestId: string,
    connection: string,
    allow: readonly ("read" | "act")[],
    from: number,
    signed?: { readonly action: string; readonly approval: string },
  ): void;
  onCustom(listener: (event: CustomEvent) => void): () => void;
}

export interface CustomDevice {
  ensureEpoch(): Promise<boolean>;
  /** Reads the `custom` and `custom_tools` records; undefined when they can't be opened. */
  read(): Promise<readonly CustomServer[] | undefined>;
  /** Signs a raise of a connection's level with this device's presence key (connectors spec, rule 90): the same check curated connectors use. */
  signPermissions?(ask: PermissionsAsk): Promise<PermissionsSigned>;
}

export type ConsentCheck = (
  url: string,
  where: { authOrigin: string; callback: string },
) => { ok: true } | { ok: false; code: "wrong_endpoint" | "wrong_redirect" };

export interface CustomCoreOptions {
  chat: CustomChat;
  device: CustomDevice;
  browser: ConsentBrowser;
  callback: string;
  returnTo: "web" | "native";
  newId: () => string;
  check: ConsentCheck;
  scheme?: string | undefined;
  waitMs?: number;
  patienceMs?: number;
  now?: () => number;
}

const OFF: CustomState = { status: "off", servers: [], removals: {} };
const PROBE_WAIT_MS = 30_000;
const CONSENT_WAIT_MS = 30_000;
const PATIENCE_MS = 5 * 60_000;
const DISCONNECT_WAIT_MS = 30_000;
const PERMISSIONS_WAIT_MS = 30_000;

export class CustomCore implements CustomSource {
  #state: CustomState;
  readonly #listeners = new Set<() => void>();
  readonly #options: CustomCoreOptions;
  /** The authorization host each proposal showed the person: the one sign-in page that may open for it. */
  readonly #shown = new Map<string, string>();
  /** Every proposal your Sylo told this device of (an Add card in the chat is drawn from one), until it lapses. */
  readonly #proposals = new Map<string, CustomProposal>();
  readonly #stopHearing: () => void;
  #active: { connectId?: string; abandon: () => void } | undefined;

  constructor(options: CustomCoreOptions) {
    this.#options = options;
    this.#state = { status: options.chat.takesCustom ? "loading" : "off", servers: [], removals: {} };
    this.#stopHearing = options.chat.onCustom((event) => {
      if (event.kind !== "custom_proposed") return;
      // the host a proposal showed is the one sign-in page that may open for it, whoever asked for the proposal
      this.#proposals.set(event.proposal.proposalId, event.proposal);
      if (event.proposal.authHost !== undefined) this.#shown.set(event.proposal.proposalId, event.proposal.authHost);
      for (const [id, held] of this.#proposals) if (held.expires > 0 && held.expires < (this.#options.now ?? Date.now)()) this.#proposals.delete(id);
      for (const listener of this.#listeners) listener();
    });
  }

  /** The proposal an Add card names, while it stands: undefined once it lapsed, was never told to this device, or this device cannot connect it. */
  proposed = (proposalId: string): CustomProposal | undefined => {
    const held = this.#proposals.get(proposalId);
    return held === undefined || !this.#options.chat.takesCustom || (held.expires > 0 && held.expires < (this.#options.now ?? Date.now)()) ? undefined : held;
  };

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  getState = (): CustomState => (this.#options.chat.takesCustom || this.#state.status === "off" ? this.#state : OFF);

  /** Reads the records once your Sylo's connection says it speaks custom connectors (it may open after this core was made). */
  sync(): void {
    if (this.#options.chat.takesCustom && this.#state.status === "off") {
      this.#set({ status: "loading" });
      void this.refresh();
    }
  }

  async refresh(): Promise<void> {
    if (!this.#options.chat.takesCustom) return;
    const servers = await this.#options.device.read();
    this.#set(servers === undefined ? { status: "unavailable" } : { status: "ready", servers });
  }

  async probe(url: string, signal: AbortSignal): Promise<ProbeEnd> {
    const { chat, newId } = this.#options;
    if (!chat.takesCustom) return { ok: false, code: "not_available" };
    const probeId = newId();
    const heard = this.#hear((e) => (e.kind === "custom_proposed" || e.kind === "custom_failed") && e.probeId === probeId);
    const stop = () => heard.stop();
    signal.addEventListener("abort", stop, { once: true });
    try {
      chat.customProbe(probeId, url);
      const event = await heard.wait(this.#options.waitMs ?? PROBE_WAIT_MS);
      if (signal.aborted) return { ok: false, code: "cancelled" };
      if (event?.kind === "custom_proposed") {
        // the host shown on the Review step is the one the sign-in page must be on
        if (event.proposal.authHost !== undefined) this.#shown.set(event.proposal.proposalId, event.proposal.authHost);
        return { ok: true, proposal: event.proposal };
      }
      return { ok: false, code: event?.kind === "custom_failed" ? asCode(event.code) : "unavailable" };
    } finally {
      signal.removeEventListener("abort", stop);
      heard.stop();
    }
  }

  connect(target: ConnectTarget, onPhase: (phase: ConnectPhase) => void): Promise<ConnectEnd> {
    // readied inside the tap: browsers open a window only from one
    const tab = this.#options.browser.begin();
    this.#active?.abandon();
    let cancelled = false;
    let release: (() => void) | undefined;
    const abandon = () => {
      cancelled = true;
      tab.close();
      release?.();
    };
    const active: { connectId?: string; abandon: () => void } = { abandon };
    this.#active = active;
    const run = async (): Promise<Ended> => {
      const { chat, device, newId } = this.#options;
      if (!chat.takesCustom) return { kind: "failed", code: "not_available" };
      onPhase("preparing");
      if (!(await device.ensureEpoch())) return { kind: "failed", code: "unavailable" };
      if (cancelled) return { kind: "failed", code: "cancelled" };
      const connectId = newId();
      active.connectId = connectId;
      const result = this.#hear<Extract<CustomEvent, { kind: "account_result" }>>((e) => e.kind === "account_result" && e.connectId === connectId);
      const first = this.#hear(
        (e) => (e.kind === "custom_consent" || e.kind === "account_result" || e.kind === "account_not_sent") && e.connectId === connectId,
      );
      release = () => {
        result.stop();
        first.stop();
      };
      try {
        chat.customConnect(connectId, this.#options.returnTo, target);
        const event = await first.wait(this.#options.waitMs ?? CONSENT_WAIT_MS);
        if (cancelled) return { kind: "failed", code: "cancelled" };
        if (event?.kind === "account_result") return ended(event);
        if (event?.kind !== "custom_consent") return { kind: "failed", code: "unavailable" };
        const authHost = "proposalId" in target ? this.#shown.get(target.proposalId) : this.#state.servers.find((s) => s.server === target.server)?.authHost;
        const origin = authHost === undefined ? undefined : `https://${authHost}`;
        // Opened only if the URL is on the host the person saw and returns to our callback; else nothing opens.
        const checked =
          origin === undefined
            ? ({ ok: false, code: "wrong_endpoint" } as const)
            : this.#options.check(event.url, { authOrigin: origin, callback: this.#options.callback });
        if (!checked.ok) return { kind: "failed", code: checked.code };
        onPhase("browser");
        const patience = Math.min(Math.max(0, event.expires - (this.#options.now ?? Date.now)()) + 10_000, this.#options.patienceMs ?? PATIENCE_MS);
        const seen = await Promise.race([
          result.wait(patience).then((e) => ({ e })),
          tab.show(event.url, this.#options.returnTo === "native" ? this.#options.scheme : undefined).then((b) => ({ b })),
        ]);
        if (cancelled) return { kind: "failed", code: "cancelled" };
        if ("e" in seen) {
          if (seen.e === undefined) {
            chat.cancelConnect?.(connectId);
            return { kind: "failed", code: "expired" };
          }
          return ended(seen.e);
        }
        if (seen.b === "unopened") return { kind: "failed", code: "browser_unopened" };
        onPhase("connecting");
        const late = await result.wait(seen.b === "returned" ? patience : 10_000);
        if (cancelled) return { kind: "failed", code: "cancelled" };
        if (late === undefined) {
          chat.cancelConnect?.(connectId);
          return { kind: "failed", code: seen.b === "returned" ? "expired" : "cancelled" };
        }
        return ended(late);
      } finally {
        release?.();
        tab.close();
        if (this.#active === active) this.#active = undefined;
        void this.refresh();
      }
    };
    return run().then(async (end) => {
      if (end.kind !== "connected-connection") return end;
      await this.refresh();
      const held = this.#state.servers.find((s) => s.accounts.some((a) => a.id === end.connection));
      return { kind: "connected", server: held?.server ?? "", tools: held?.tools.length ?? 0 };
    });
  }

  cancel(): void {
    const active = this.#active;
    if (active === undefined) return;
    if (active.connectId !== undefined) this.#options.chat.cancelConnect?.(active.connectId);
    active.abandon();
  }

  async disconnect(connection: string): Promise<boolean> {
    const { chat, newId } = this.#options;
    if (!chat.takesCustom) return false;
    const connectId = newId();
    this.#set({ removals: { ...this.#state.removals, [connection]: "removing" } });
    const heard = this.#hear((e) => (e.kind === "account_result" || e.kind === "account_not_sent") && e.connectId === connectId);
    chat.disconnectAccount(connectId, connection);
    const event = await heard.wait(DISCONNECT_WAIT_MS);
    heard.stop();
    const ok = event?.kind === "account_result" && event.outcome === "disconnected";
    const { [connection]: _gone, ...rest } = this.#state.removals;
    this.#set({ removals: ok ? rest : { ...rest, [connection]: "failed" } });
    if (ok) await this.refresh();
    return ok;
  }

  /**
   * Sets a connection's level. Lowering (`act` to `read`) is sent at once; raising it again is signed first with this device's presence key, its check
   * showing the words below, as a curated connector's raise is, and sent with that approval. The record's generation is the version it is made from.
   */
  setLevel = async (connection: string, level: CustomLevel): Promise<boolean> => {
    const { chat, device, newId } = this.#options;
    const server = this.#state.servers.find((s) => s.accounts.some((a) => a.id === connection));
    const held = server?.accounts.find((a) => a.id === connection);
    if (server === undefined || held === undefined || chat.changePermissions === undefined) {
      return false;
    }
    if (level === held.level) {
      return true;
    }
    const requestId = newId();
    const allow = level === "act" ? (["read", "act"] as const) : (["read"] as const);
    let raise: { action: string; approval: string } | undefined;
    if (level === "act") {
      if (device.signPermissions === undefined) {
        return false;
      }
      const title = plain(server.title, TITLE_CUT);
      const signed = await device.signPermissions({
        connector: server.server,
        connection,
        requestId,
        offered: ["read", "act"],
        wanted: ["read", "act"],
        from: held.generation,
        prompt: t`Confirm it's you to let your Sylo make changes through ${title}`,
        label: (cls) => (cls === "act" ? t`Add and change things` : t`Look things up`),
      });
      if (!signed.ok) {
        return false;
      }
      raise = { action: signed.action, approval: signed.approval };
    }
    const heard = this.#hear((e) => (e.kind === "permissions_result" || e.kind === "permissions_not_sent") && e.requestId === requestId);
    try {
      chat.changePermissions(requestId, connection, allow, held.generation, raise);
      const event = await heard.wait(PERMISSIONS_WAIT_MS);
      const ok = event?.kind === "permissions_result" && event.outcome === "changed";
      // changed, or refused from a generation that is gone: either way the records are read again
      if (ok || (event?.kind === "permissions_result" && event.code === "stale")) {
        await this.refresh();
      }
      return ok;
    } finally {
      heard.stop();
    }
  };

  async remove(server: string): Promise<boolean> {
    const held = this.#state.servers.find((s) => s.server === server);
    if (held === undefined) return false;
    const ends = await Promise.all(held.accounts.map((a) => this.disconnect(a.id)));
    return ends.every(Boolean);
  }

  dispose(): void {
    this.#stopHearing();
    this.#active?.abandon();
  }

  #hear<E extends CustomEvent>(match: (event: CustomEvent) => boolean): { wait(ms: number): Promise<E | undefined>; stop(): void } {
    let heard: E | undefined;
    const waiting = new Set<(event: E | undefined) => void>();
    const off = this.#options.chat.onCustom((event) => {
      if (heard === undefined && match(event)) {
        heard = event as E;
        for (const settle of [...waiting]) settle(heard);
      }
    });
    const stop = () => {
      off();
      for (const settle of [...waiting]) settle(undefined);
    };
    const wait = (ms: number): Promise<E | undefined> =>
      heard !== undefined
        ? Promise.resolve(heard)
        : new Promise((resolve) => {
            const settle = (event: E | undefined) => {
              clearTimeout(timer);
              waiting.delete(settle);
              resolve(event);
            };
            const timer = setTimeout(() => settle(undefined), ms);
            waiting.add(settle);
          });
    return { wait, stop };
  }

  #set(change: Partial<CustomState>): void {
    this.#state = { ...this.#state, ...change };
    for (const listener of this.#listeners) listener();
  }
}

const CODES: readonly string[] = [
  "not_mcp",
  "registration_unavailable",
  "unavailable",
  "not_available",
  "declined",
  "expired",
  "cancelled",
  "wrong_endpoint",
  "wrong_redirect",
  "browser_unopened",
  "limit_reached",
  "invalid_url",
];

function asCode(code: string | undefined): CustomCode {
  return CODES.includes(code ?? "") ? (code as CustomCode) : "unavailable";
}

/** `connected` carries the connection's id: the caller reads the records again to say which server it is. */
type Ended = ConnectEnd | { kind: "connected-connection"; connection: string };
function ended(event: Extract<CustomEvent, { kind: "account_result" }>): Ended {
  if (event.outcome === "connected") return { kind: "connected-connection", connection: event.connection ?? "" };
  return { kind: "failed", code: event.outcome === "failed" ? asCode(event.code) : asCode(event.outcome) };
}
