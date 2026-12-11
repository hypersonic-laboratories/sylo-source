/**
 * The sample store behind the connect screens in the sample-data build (the founder: "Connectors (get email access first)"; onboarding's
 * connect step, Settings' Connectors). A signed-in build never reads it: there the screens run on the person's real accounts
 * (./live, through ./use-connectors). Here there is no server, so connecting stands in a sample account after a beat.
 *
 *   useConnectors.getState().begin('gmail')        // onboarding: the sheet opens
 *   useConnectors.getState().signedIn('draft')     // it said yes: "Connecting…" until the sample account stands in
 *   useConnectors.getState().cancel()              // closed: nothing changes
 *   useConnectors.getState().disconnect('gmail')   // Settings → Connectors, after its question
 *   useConnectors.getState().skip()                // onboarding's Not now (a later errand can ask again)
 */
import { t } from "@lingui/core/macro";
import { create } from "zustand";
import { persist } from "zustand/middleware";

import { announce, haptic } from "@/design";
import { zustandStorage } from "@/state/storage";

import { lookOf } from "./look";
import { LEVELS } from "./source";

export type EmailProvider = "gmail" | "outlook";

/** What a connector lets Sylo do: read · draft · act. */
export type ConnectorLevel = "read" | "draft" | "act";

/** One connected email account, as the app sees it: its label, never its token. */
export type EmailConnection = {
  provider: EmailProvider;
  /** Masked: "y···@arbourstudio.com". */
  account: string;
  /** Every level it allows, up to the one chosen when it was connected. */
  levels: ConnectorLevel[];
  connectedAt: number;
};

/** The one sign-in in flight: the sheet is up, the pod is finishing it, or it ended without a connection. */
export type ConnectAttempt = { provider: EmailProvider; phase: "signing-in" | "connecting" | "cancelled" | "failed" };

/** What the pod reports (the stream's `ConnectorAccess`). A failure never carries the provider's words. */
export type ConnectorEvent =
  | { type: "connector.connected"; connection: EmailConnection }
  | { type: "connector.failed"; provider: EmailProvider; reason: "cancelled" | "denied" | "unavailable" }
  | { type: "connector.disconnected"; provider: EmailProvider };

export const PROVIDERS: Record<EmailProvider, { name: string; company: string; covers: string; sample: string; letter: string; ink: string }> = {
  gmail: { name: "Gmail", sample: "y···@arbourstudio.com", ...lookOf("gmail") },
  outlook: { name: "Outlook", sample: "y···@outlook.com", ...lookOf("outlook") },
};
export const EMAIL_PROVIDERS: EmailProvider[] = ["gmail", "outlook"];

/** The pod trading the sign-in for its token (honest timing: "Connecting…" holds until it's done). */
const CONNECT_MS = 1100;

type Connections = Partial<Record<EmailProvider, EmailConnection>>;

/** Dev seeds (`?state=` on the step and on Settings → Connectors). */
export type ConnectSeed = "none" | "gmail" | "both" | "skipped" | "connecting" | "cancelled" | "failed" | "sheet";

type ConnectorsStore = {
  connections: Connections;
  attempt: ConnectAttempt | null;
  /** When onboarding's Not now was chosen (null: never skipped). */
  skippedAt: number | null;
  begin: (provider: EmailProvider) => void;
  /** The sign-in said yes, at the level chosen (full, read, draft and send, when none is given). */
  signedIn: (level?: ConnectorLevel) => void;
  cancel: () => void;
  disconnect: (provider: EmailProvider) => void;
  skip: () => void;
  /** Dev: fail the next sign-in (the provider said no). */
  failNext: boolean;
  seed: (s: ConnectSeed) => void;
};

const connection = (provider: EmailProvider, at: number, level: ConnectorLevel = "act"): EmailConnection => ({
  provider,
  account: PROVIDERS[provider].sample,
  levels: LEVELS.slice(0, LEVELS.indexOf(level) + 1),
  connectedAt: at,
});

export const useConnectors = create<ConnectorsStore>()(
  persist(
    (set, get) => ({
      connections: {},
      attempt: null,
      skippedAt: null,
      failNext: false,
      begin: (provider) => set({ attempt: { provider, phase: "signing-in" } }),
      signedIn: (level) => {
        const a = get().attempt;
        if (!a || a.phase !== "signing-in") return;
        set({ attempt: { ...a, phase: "connecting" } });
        setTimeout(() => {
          const now = get().attempt;
          // closed or replaced meanwhile: this answer is stale
          if (now?.provider !== a.provider || now.phase !== "connecting") return;
          const name = PROVIDERS[a.provider].name;
          if (get().failNext) {
            set({ attempt: { ...a, phase: "failed" }, failNext: false });
            haptic("error");
            announce(t`Couldn’t connect ${name}. Try again.`, { assertive: true });
            return;
          }
          set({ attempt: null, skippedAt: null, connections: { ...get().connections, [a.provider]: connection(a.provider, Date.now(), level) } });
          // the causal frame: the row turns to the account now
          haptic("success");
          announce(t`${name} connected.`);
        }, CONNECT_MS);
      },
      cancel: () => {
        const a = get().attempt;
        if (a?.phase !== "signing-in") return;
        set({ attempt: { ...a, phase: "cancelled" } });
        // the line under the providers says it too (iOS ignores liveRegion)
        announce(t`Nothing was connected.`);
      },
      disconnect: (provider) => {
        const c = get().connections[provider];
        if (!c) return;
        const rest = { ...get().connections };
        delete rest[provider];
        set({ connections: rest });
        const name = PROVIDERS[provider].name;
        announce(t`${name} disconnected.`);
      },
      skip: () => set({ skippedAt: Date.now(), attempt: null }),
      seed: (s) => {
        const now = Date.now();
        const base = { attempt: null, failNext: false, skippedAt: null, connections: {} as Connections };
        if (s === "gmail") set({ ...base, connections: { gmail: connection("gmail", now) } });
        else if (s === "both") set({ ...base, connections: { gmail: connection("gmail", now), outlook: connection("outlook", now) } });
        else if (s === "skipped") set({ ...base, skippedAt: now });
        else if (s === "connecting") set({ ...base, attempt: { provider: "gmail", phase: "connecting" } });
        else if (s === "cancelled") set({ ...base, attempt: { provider: "gmail", phase: "cancelled" } });
        else if (s === "failed") set({ ...base, attempt: { provider: "gmail", phase: "failed" } });
        else set(base);
      },
    }),
    {
      name: "sylo.connectors",
      storage: zustandStorage,
      version: 1,
      // labels only (no token exists on the phone); a sign-in in flight doesn't outlive the app
      partialize: ({ connections, skippedAt }) => ({ connections, skippedAt }),
    },
  ),
);

/** The connected providers, in the providers' order. */
export function connectedProviders(c: Connections): EmailProvider[] {
  return EMAIL_PROVIDERS.filter((p) => !!c[p]);
}
