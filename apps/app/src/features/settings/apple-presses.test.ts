/**
 * The presses that open Apple's sheets, on Plan & Sparks and on Data controls' delete card, run as the screens run them in a headless React root
 * (fx/test-hook-root.ts), over a scripted App Store (core/billing/purchases/fake.ts), the real inbox and flows, and a backend that answers when let go.
 * Their buttons and rows are stood in by parts that keep what each was handed, so a test presses them as a person does: twice in one frame among them.
 */
import type { BillingOffer, OpenBillingState, SubscriptionSummary } from "@sylo/protocol/api/billing";
import { createElement, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

import type { AppleDeps } from "../../core/billing/apple/apple-billing.ts";
import { AppleInbox } from "../../core/billing/apple/inbox.ts";
import type { AppleOutcome, BillingResult } from "../../core/billing/billing-client.ts";
import { FakePurchases, fakeProduct } from "../../core/billing/purchases/fake.ts";
import type { StoreResult, StoreTransaction } from "../../core/billing/purchases/types.ts";
import { hookRoot } from "../../fx/test-hook-root.ts";

/** What the screens are handed (the session's billing, its state, the flows' parts) and what their buttons and rows were last handed, by name. */
const { harness, kept, box, none } = vi.hoisted(() => {
  const harness = {
    api: undefined as unknown,
    deps: undefined as unknown,
    billing: { kind: "closed" } as unknown,
    parts: new Map<string, { readonly onPress?: () => void }>(),
  };
  /** A part that keeps its props under its words, and draws its children. */
  const kept =
    (name: "label" | "title") =>
    (props: Record<string, unknown> & { readonly children?: ReactNode }): ReactNode => {
      const key = (props.accessibilityLabel ?? props[name]) as string | undefined;
      if (key !== undefined) {
        harness.parts.set(key, props as { readonly onPress?: () => void });
      }
      return props.children ?? null;
    };
  const box = ({ children }: { readonly children?: ReactNode }): ReactNode => children ?? null;
  const none = (): null => null;
  return { harness, kept, box, none };
});

vi.mock("react-native", () => ({ Platform: { OS: "ios" }, StyleSheet: { create: <T>(styles: T) => styles }, View: box, ActivityIndicator: none }));
vi.mock("expo-router", () => ({ useLocalSearchParams: () => ({}), useNavigation: () => ({ setParams: () => undefined }) }));
vi.mock("@/api", () => ({ MOCK: false }));
vi.mock("@/release", () => ({ RELEASE: { store: { build: true, webLink: false } } }));
vi.mock("@/session/session", () => ({
  useSession: (pick: (state: { billing: unknown; deletion: undefined }) => unknown) => pick({ billing: harness.api, deletion: undefined }),
}));
vi.mock("@/core/billing/use-billing", () => ({
  useBilling: () => ({ billing: harness.billing, unread: false, reread: async () => harness.billing, show: () => undefined }),
}));
vi.mock("@/core/billing/apple/live", () => ({ appleDeps: () => harness.deps }));
vi.mock("@/core/billing/open-stripe", () => ({ openStripe: async () => undefined, returnTarget: () => "web" }));
vi.mock("@/core/deletion/use-deletion", () => ({
  useDeletion: () => ({ snapshot: { status: "none" }, ask: async () => ({ ok: true }), cancel: async () => ({ ok: true }) }),
}));
vi.mock("@/design", () => {
  const colors = new Proxy({}, { get: () => new Proxy({}, { get: () => "#000000" }) });
  return {
    radius: { card: 0, panel: 0, full: 0 },
    layout: { control: 0 },
    useTheme: () => ({ colors }),
    announce: () => undefined,
    haptic: () => undefined,
  };
});
vi.mock("@/ui", () => ({ Button: kept("label"), Field: none, Text: box, lastWordsTogether: (words: string) => words }));
vi.mock("./parts", () => ({ Row: kept("title"), Group: box, GroupTitle: box, ErrorLine: none, SettingsPage: box }));
vi.mock("./links", () => ({ openSite: () => undefined, SITE: { terms: "", privacy: "" } }));
vi.mock("./SparksMeter", () => ({ SparksMeter: none }));
vi.mock("./SparksUsageScreen", () => ({ SparksUsageSection: none }));
vi.mock("./sparks-live", () => ({ refreshSparks: async () => undefined, useLiveSparks: () => undefined }));
vi.mock("@/fx", () => ({ RollingNumber: none }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/state/onboarding", () => ({ useAgentName: () => "your Sylo" }));
vi.mock("@/features/library/sync", () => ({ useStorageKnown: () => false, useStorageRead: () => undefined }));
vi.mock("@/features/library/storage/model", () => ({ overageWords: () => "" }));
vi.mock("@/features/chat/approval/HoldToConfirm", () => ({ HoldToConfirm: none }));

import { DeleteAccountScreen } from "./DeleteAccountScreen.tsx";
import { PlanScreen } from "./PlanScreen.tsx";

const TOKEN = "00000000-0000-4000-8000-000000000001";
const IDS = ["com.example.sylo.plus.monthly", "com.example.sylo.pro.monthly"] as const;

const sub = (fields: Partial<SubscriptionSummary> = {}): SubscriptionSummary => ({
  status: "active",
  periodEnd: Date.UTC(2026, 11, 10, 12),
  cancelAtPeriodEnd: false,
  source: "apple",
  renewsAs: null,
  alsoLive: null,
  ...fields,
});
const state = (fields: Partial<OpenBillingState> = {}): OpenBillingState => ({
  open: true,
  plan: "free",
  offers: { plus_month: null, pro_month: null },
  subscription: null,
  code: null,
  sources: { web: false, apple: true },
  apple: { token: TOKEN },
  ...fields,
});

/** The account's backend: `begin` waits until the test lets it go, and every transaction is accepted. */
class Backend {
  readonly begun: BillingOffer[] = [];
  readonly waiting: (() => void)[] = [];
  readonly now: OpenBillingState;

  constructor(now: OpenBillingState) {
    this.now = now;
  }

  state(): Promise<BillingResult<OpenBillingState>> {
    return Promise.resolve({ ok: true, value: this.now });
  }

  stateFromApple(): Promise<BillingResult<OpenBillingState>> {
    return this.state();
  }

  appleBegin(offer: BillingOffer): Promise<BillingResult<string>> {
    this.begun.push(offer);
    return new Promise((resolve) => this.waiting.push(() => resolve({ ok: true, value: TOKEN })));
  }

  appleTransaction(): Promise<AppleOutcome> {
    return Promise.resolve({ kind: "accepted", state: { ...this.now, plan: "plus", subscription: sub() } });
  }
}

async function settle(): Promise<void> {
  for (let turn = 0; turn < 50; turn += 1) {
    await Promise.resolve();
  }
}

/** A signed-in iPhone: the session's billing, its state, and the flows over the scripted App Store and the real inbox. */
function iphone(now: OpenBillingState, script: Partial<FakePurchases["script"]> = {}): { store: FakePurchases; backend: Backend } {
  const store = new FakePurchases({ products: { ok: true, value: [fakeProduct(IDS[0], "plus"), fakeProduct(IDS[1], "pro")] }, ...script });
  const backend = new Backend(now);
  const inbox = new AppleInbox(store);
  inbox.attach(backend);
  const deps: AppleDeps = { api: backend, inbox, purchases: store, ids: IDS };
  Object.assign(harness, { api: backend, deps, billing: { kind: "open", state: now } });
  harness.parts.clear();
  return { store, backend };
}

const press = (name: string): void => {
  const part = harness.parts.get(name);
  expect(part?.onPress, name).toBeTypeOf("function");
  part?.onPress?.();
};

describe("Plan & Sparks on the iPhone", () => {
  it("starts one of Apple's flows for two presses in the same frame, and the next once it has ended", async () => {
    const { store, backend } = iphone(state());
    const root = hookRoot();
    root.render(createElement(PlanScreen));
    await settle();
    root.flush();
    // the App Store was read: Plus and Pro each have their Subscribe
    press("Subscribe to Plus");
    press("Subscribe to Pro");
    press("Restore purchases");
    await settle();
    expect(backend.begun).toEqual(["plus_month"]);
    expect(store.opened.restore).toBe(0);
    backend.waiting[0]?.();
    await settle();
    root.flush();
    expect(store.purchased).toEqual([{ id: IDS[0], accountToken: TOKEN }]);
    press("Subscribe to Pro");
    await settle();
    expect(backend.begun).toEqual(["plus_month", "pro_month"]);
    root.unmount();
  });
});

describe("the delete card on the iPhone", () => {
  it("opens Apple's sheet once for two taps in the same frame, and again once it has closed", async () => {
    const { store } = iphone(state({ plan: "plus", subscription: sub() }));
    const closing: ((changed: StoreResult<readonly StoreTransaction[]>) => void)[] = [];
    store.manage = () => {
      store.opened.manage += 1;
      return new Promise((resolve) => closing.push(resolve));
    };
    const root = hookRoot();
    root.render(createElement(DeleteAccountScreen));
    press("Manage in your Apple account");
    press("Manage in your Apple account");
    await settle();
    expect(store.opened.manage).toBe(1);
    closing[0]?.({ ok: true, value: [] });
    await settle();
    root.flush();
    press("Manage in your Apple account");
    await settle();
    expect(store.opened.manage).toBe(2);
    root.unmount();
  });
});
