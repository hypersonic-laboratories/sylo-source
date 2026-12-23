/**
 * Plan & Sparks: the honest meter, and everything about the plan on one page (Settings' plan card is its one way in). How many Sparks are left
 * this week, when they refill, where they went, what's in storage, and what each plan gives.
 *
 *   244.8M                       ← numeric.display, rolls when it changes (RollingNumber)
 *   Sparks left this week
 *   ▰▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱▱
 *   2% used · Your weekly Sparks refill tomorrow.
 *
 *   Where your Sparks went   5.2M, the bar, a row for each kind of work (./SparksUsageScreen.tsx)
 *   Storage   1.2 GB of 5 GB
 *   Plans     Free (yours) · Plus   (a plan that isn't for sale, Max, is listed too when it is yours)
 *
 * - What billing shows is core/billing/plan-surface.ts's to say, from the platform, the build and what the backend and the App Store answer: an iPhone
 *   sells through Apple (with Restore purchases and the legal links), the web and the desktop app through Stripe, an Android store build nothing. A build
 *   with the web link (core/billing/web-link) adds the iPhone's rows to buy on the web, on the US storefront, and Stripe's plans in an Android store build.
 *   The deep gradient is spent once per view, on Plus's one button.
 * - No mascot near prices; amounts are static; numbers are tabular.
 *
 * Dev: /settings/plan?autoplay=spend (an errand spends 1.3M twice: the number rolls),
 * ?sparks=near|out, ?plan=max|free (the Sylo's own reading of the week, which names the refill time exactly), and on sample data the billing states of
 * core/billing/apple/pretend.ts: ?as=ios|android|android-store|android-link|web, ?billing=, ?web=closed, ?products=, ?storefront=, ?appleid=taken,
 * ?next= and ?said= (./devRoutes.ts lists them).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type BillingOffer, sourcesOf } from "@sylo/protocol/api/billing";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { MOCK } from "@/api";
import { manage, readStore, restore, subscribe } from "@/core/billing/apple/apple-billing";
import { appleDeps } from "@/core/billing/apple/live";
import { type StripeDoor, stripePage } from "@/core/billing/billing-api";
import { type BillingProblem, billingProblemLine } from "@/core/billing/billing-client";
import { openStripe, returnTarget } from "@/core/billing/open-stripe";
import {
  APPLE_WORDS,
  checkoutReturnLine,
  codeLine,
  codeUsedLine,
  firstMonthOffer,
  looksLikeCode,
  manageSaid,
  restoreSaid,
  type Said,
  statusLine,
  subscribeSaid,
} from "@/core/billing/plan-lines";
import { APPLE_SUBSCRIPTIONS, type PlanSurface, planSurface, type StoreSide, surfaceOs } from "@/core/billing/plan-surface";
import type { StoreProduct } from "@/core/billing/purchases/types";
import { type OpenBilling, useBilling } from "@/core/billing/use-billing";
import { webLinkFeature } from "@/core/billing/web-link/gate";
import { listenForReturns, WindowReturn } from "@/core/billing/window-return";
import { usePinned } from "@/core/server/use-pinned";
import { radius, useTheme } from "@/design";
import { overageWords } from "@/features/library/storage/model";
import { useStorageKnown, useStorageRead } from "@/features/library/sync";
import { clockNow } from "@/features/things/time";
import { RollingNumber } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";
import { useAgentName } from "@/state/onboarding";
import { Button, Field, lastWordsTogether, Text } from "@/ui";
import { useDevPinned } from "./dev-pinned";
import { PRIVACY, TERMS } from "./glyphs";
import { openSite, SITE } from "./links";
import { BLOCK_AIR } from "./page-air";
import { ErrorLine, Group, Row, SettingsPage } from "./parts";
import { noLimitWords, storageWords } from "./plan-card";
import { SparksMeter } from "./SparksMeter";
import { SparksUsageSection } from "./SparksUsageScreen";
import {
  amount,
  bytes,
  cardWords,
  LOW_AT,
  type Plan,
  refillLine,
  sparksLeft,
  usedPercent,
  usePlan,
  usePlanOverage,
  usePlanStorage,
  usePlanStore,
} from "./sparks";
import { refreshSparks, useLiveSparks } from "./sparks-live";

const CARD_ICON = { ios: "creditcard", android: "credit_card", web: "credit_card" } as const;
const CODE_ICON = { ios: "tag", android: "tag", web: "tag" } as const;
const RESTORE_ICON = { ios: "arrow.clockwise", android: "refresh", web: "refresh" } as const;

// dev, sample data only: the billing states over a pretend App Store and backend; `__DEV__` is false in a release bundle, which then drops the require
const pretend: typeof import("@/core/billing/apple/pretend") | null = __DEV__ && MOCK ? require("@/core/billing/apple/pretend") : null;

// The way to the web billing (its rows, its opener and the returns from it), in the builds that link to it; production's bundle never requires it.
const webLink = RELEASE.store.webLink ? webLinkFeature() : undefined;
const useWebBilling = webLink?.useWebBilling ?? ((): undefined => undefined);
const WebRows = webLink?.WebBillingRows;

/** What a press is waiting on: Stripe's page, the code, or one of Apple's (a purchase, Restore, the manage sheet). One at a time. */
type Busy = StripeDoor | "code" | "apple-plus" | "apple-pro" | "restore" | "manage-apple";

/** How long the router needs to put a first-rendered page's address up (measured: 5 ms; a margin for a slow device). */
const ROUTER_SETTLES_MS = 300;

export function PlanScreen() {
  useDevPinned();
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const params = useLocalSearchParams<{
    autoplay?: string;
    sparks?: string;
    plan?: string;
    billing?: string;
    checkout?: string;
    as?: string;
    web?: string;
    products?: string;
    storefront?: string;
    appleid?: string;
    next?: string;
    said?: string;
  }>();
  const [sample] = useState(() => pretend?.pretendPlan(params));
  useState(() => {
    if (!__DEV__ || !MOCK) return;
    if (params.sparks === "near") usePlanStore.getState().setUsed(228e6);
    if (params.sparks === "out") usePlanStore.getState().setUsed(250e6);
    // a plan as the Sylo reads it (the refill time is exact then): /settings/plan?plan=max or ?plan=free
    if (params.plan === "max") usePlanStore.getState().setLive({ plan: "max", used: 5.2e6, limit: 10e9, renews: clockNow() + 3 * 86_400_000 });
    if (params.plan === "free") usePlanStore.getState().setLive({ plan: "free", used: 5.2e6, limit: 250e6, renews: clockNow() + 3 * 86_400_000 });
  });
  useLiveSparks();
  useStorageRead();
  // undefined until your Sylo says which plan you're on: the screen says it is asking, and no plan is marked as yours
  const plan = usePlan();
  const live = usePlanStore((s) => s.live);
  const storage = usePlanStorage();
  const overage = usePlanOverage();
  const storageKnown = useStorageKnown();
  const left = plan === undefined ? undefined : sparksLeft(plan);
  const pct = plan === undefined ? 0 : usedPercent(plan);
  // a known, limited week: what it went on has something to show
  const limited = left !== undefined && left !== null;
  const leftAmount = left === undefined || left === null ? "" : amount(left);

  useEffect(() => {
    if (!__DEV__ || !MOCK || params.autoplay !== "spend") return;
    const ts = [setTimeout(() => usePlanStore.getState().spend(1.3e6), 1800), setTimeout(() => usePlanStore.getState().spend(1.3e6), 3600)];
    return () => ts.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const usedBytes = bytes(storage.used);
  const limitBytes = storage.limit ? bytes(storage.limit) : "";
  const pinned = usePinned();
  const stored = storageWords(usedBytes, limitBytes, pinned);
  // a week with no limit has nothing to carry over; the sample says it is one
  const footer =
    MOCK && !live
      ? t`A sample plan, so you can see how Sparks work. Nothing is charged in this preview.`
      : pinned
        ? undefined
        : t`What you haven’t used doesn’t carry over.`;
  const storagePct = storage.limit ? Math.min(100, (storage.used / storage.limit) * 100) : 0;

  // Billing: closed (a 404, `{ open: false }`, no session) leaves this screen as it was before; open adds the ways to buy this platform has
  const sessionApi = useSession((s) => s.billing);
  const api = sample?.api ?? sessionApi;
  const { billing, unread, reread, show } = useBilling(api);
  // a phone back from the web billing's page in its browser reads the plan again (which syncs it), then the week
  const webBilling = useWebBilling(params.checkout, () => {
    void reread();
    void refreshSparks();
  });
  const open = billing.kind === "open" ? billing.state : undefined;
  const os = sample?.os ?? surfaceOs(Platform.OS);
  const deps = useMemo(() => sample?.deps ?? (api === undefined ? undefined : appleDeps(api)), [api, sample]);
  // the iPhone asks the App Store each time the screen opens (and on Try again): the storefront, the products, and what this Apple account holds
  const appleOpen = os === "ios" && open !== undefined && sourcesOf(open).apple;
  const [side, setSide] = useState<StoreSide>({ kind: "loading" });
  const [storeTries, setStoreTries] = useState(0);
  const openNow = useRef(open);
  openNow.current = open;
  useEffect(() => {
    const state = openNow.current;
    if (!appleOpen || deps === undefined || state === undefined) return;
    let current = true;
    setSide({ kind: "loading" });
    void readStore(deps, state).then((read) => {
      if (current) setSide({ kind: "read", ...read });
    });
    return () => {
      current = false;
    };
  }, [appleOpen, deps, storeTries]);
  const surface = planSurface({ os, store: sample?.store ?? RELEASE.store, billing, unread, tier: plan?.tier, apple: side, pinned });
  const [busy, setBusy] = useState<Busy | undefined>(undefined);
  // a problem with Stripe's page or the plan (shown above the plans) and one with the code (shown in the code's own group, where the person is looking)
  const [problem, setProblem] = useState<BillingProblem | undefined>(undefined);
  const [codeProblem, setCodeProblem] = useState<BillingProblem | undefined>(undefined);
  // how one of Apple's flows ended, in words; a purchase waiting for approval says so until its plan arrives
  const [said, setSaid] = useState<Said | undefined>(sample?.said);
  const subscribed = open !== undefined && open.subscription !== null;
  useEffect(() => {
    if (subscribed) setSaid((now) => (now?.waiting ? undefined : now));
  }, [subscribed]);
  // Stripe's Checkout left by its back arrow comes back as ?checkout=cancelled: one plain line, and the address is cleaned so a reload does not say it again
  const [returned, setReturned] = useState(() => checkoutReturnLine(params.checkout));
  // a phone's way back from Stripe's page may reach this screen while it is open, as new params: it says it too
  useEffect(() => {
    const line = checkoutReturnLine(params.checkout);
    if (line !== undefined) setReturned(line);
  }, [params.checkout]);
  // The screen's own navigation clears it, a beat after the first render: on a first web render the router has not put this page's address up yet (it is
  // still Settings'), and a param cleared before then is put back with the address; the router's own setParams acts on the focused route, which is Settings'.
  const navigation = useNavigation<{ setParams: (params: { checkout: undefined }) => void }>();
  useEffect(() => {
    if (params.checkout !== "cancelled") return;
    const timer = setTimeout(() => navigation.setParams({ checkout: undefined }), ROUTER_SETTLES_MS);
    return () => clearTimeout(timer);
  }, [params.checkout, navigation]);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState("");
  // one call at a time, held synchronously: two quick presses never start two (state alone would show it a render later)
  const going = useRef(false);
  // the web's hold while it leaves for Stripe's, released if the browser keeps the page (a blocked navigation)
  const holdTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // whether that hold is what is being held: a page shown again while a call is still in flight must not take that call's hold off
  const leaving = useRef(false);
  // the desktop app's window handed Stripe's page to the person's browser and stayed: from then on each return to the window reads the plan once
  const returns = useRef<WindowReturn | undefined>(undefined);
  const rereadRef = useRef(reread);
  rereadRef.current = reread;

  // the web leaves this page for Stripe's and holds the ways in until it is gone; shown again — Back, the browser's cache, a navigation it
  // blocked — it takes the hold off and reads the plan again (which syncs it), so a press never leaves the screen loading for good
  useEffect(() => {
    if (Platform.OS !== "web" || typeof window === "undefined") return;
    const letGo = () => {
      if (!leaving.current) return;
      leaving.current = false;
      if (holdTimer.current !== undefined) {
        clearTimeout(holdTimer.current);
        holdTimer.current = undefined;
      }
      going.current = false;
      setBusy(undefined);
      void rereadRef.current();
      void refreshSparks();
    };
    const shown = () => {
      if (document.visibilityState === "visible") letGo();
    };
    window.addEventListener("pageshow", letGo);
    document.addEventListener("visibilitychange", shown);
    const back = new WindowReturn(() => {
      void rereadRef.current();
      void refreshSparks();
    });
    returns.current = back;
    const stopReturns = listenForReturns(window, document, back);
    return () => {
      window.removeEventListener("pageshow", letGo);
      document.removeEventListener("visibilitychange", shown);
      stopReturns();
      returns.current = undefined;
      if (holdTimer.current !== undefined) clearTimeout(holdTimer.current);
    };
  }, []);

  // Stripe's page opened as it is, with no sheet of ours before it; coming back from it reads the plan again (which syncs it) and then the week
  const goTo = async (kind: StripeDoor) => {
    if (api === undefined || going.current) return;
    going.current = true;
    setBusy(kind);
    setProblem(undefined);
    setReturned(undefined);
    setSaid(undefined);
    let leavingFor = false;
    try {
      const page = await stripePage(api, kind, returnTarget());
      if (!page.ok) {
        setProblem(page.problem);
        return;
      }
      // the iPhone hands the page to the default browser, as the App Store takes a link out; elsewhere it opens as it always has
      const opened = os === "ios" && webBilling !== undefined ? await webBilling.open(page.value) : await openStripe(page.value);
      if (opened === undefined) {
        setProblem("unexpected");
        return;
      }
      // the web leaves this page for Stripe's: it stays busy until the page is gone, so a second press never opens a second Checkout
      if (opened.kind === "left") {
        leavingFor = true;
        leaving.current = true;
        holdTimer.current = setTimeout(() => {
          leaving.current = false;
          holdTimer.current = undefined;
          going.current = false;
          setBusy(undefined);
        }, 15000);
        return;
      }
      if (opened.kind === "elsewhere") {
        returns.current?.handedOff();
        return;
      }
      setReturned(checkoutReturnLine(opened.checkout));
      await reread();
      void refreshSparks();
    } finally {
      if (!leavingFor) {
        going.current = false;
        setBusy(undefined);
      }
    }
  };

  const holdCode = async () => {
    if (api === undefined || going.current) return;
    if (!looksLikeCode(typed)) {
      setCodeProblem("code_invalid");
      return;
    }
    going.current = true;
    setBusy("code");
    setCodeProblem(undefined);
    try {
      const held = await api.holdCode(typed);
      if (!held.ok) {
        setCodeProblem(held.problem);
        return;
      }
      setTyping(false);
      setTyped("");
      await reread();
    } finally {
      going.current = false;
      setBusy(undefined);
    }
  };

  const dropCode = async () => {
    if (api === undefined || going.current) return;
    going.current = true;
    setBusy("code");
    setCodeProblem(undefined);
    try {
      const dropped = await api.dropCode();
      if (!dropped.ok) setCodeProblem(dropped.problem);
      else await reread();
    } finally {
      going.current = false;
      setBusy(undefined);
    }
  };

  // Apple's flows: one at a time with Stripe's and the code's, held synchronously; each ends in words, and an answer with a state is drawn at once
  const apple = async (kind: Busy, flow: (on: NonNullable<typeof deps>) => Promise<Said | undefined>) => {
    if (deps === undefined || going.current) return;
    going.current = true;
    setBusy(kind);
    setProblem(undefined);
    setReturned(undefined);
    setSaid(undefined);
    try {
      setSaid(await flow(deps));
    } finally {
      going.current = false;
      setBusy(undefined);
    }
  };
  const buyFromApple = (offer: BillingOffer) =>
    apple(offer === "plus_month" ? "apple-plus" : "apple-pro", async (on) => {
      const result = await subscribe(on, offer);
      if (result.kind === "bought") {
        if (result.state === undefined) await reread();
        else show(result.state);
        void refreshSparks();
      }
      return subscribeSaid(result);
    });
  const restoreFromApple = () =>
    apple("restore", async (on) => {
      const result = await restore(on);
      if (result.kind === "restored") {
        if (result.state === undefined) await reread();
        else show(result.state);
        void refreshSparks();
      }
      return restoreSaid(result);
    });
  const manageAtApple = () =>
    apple("manage-apple", async (on) => {
      const result = await manage(on);
      if (result.kind === "read") {
        show(result.state);
        void refreshSparks();
      }
      return manageSaid(result);
    });

  const on: PlanBillingProps["on"] = {
    goTo: (kind) => void goTo(kind),
    buy: (offer) => void buyFromApple(offer),
    restore: () => void restoreFromApple(),
    manage: () => void manageAtApple(),
    retry: () => setStoreTries((n) => n + 1),
    holdCode: () => void holdCode(),
    dropCode: () => void dropCode(),
    type: setTyped,
    toggleCode: () => {
      setTyping(!typing);
      setCodeProblem(undefined);
    },
  };

  return (
    <SettingsPage title={t`Plan & Sparks`} {...(footer === undefined ? {} : { footer })}>
      {/* the balance, and the same meter as Settings' card */}
      <View style={[styles.hero, { backgroundColor: colors.bg.surface }]}>
        {plan === undefined || left === undefined ? (
          <Text variant="body" color="secondary" accessibilityLiveRegion="polite">
            {t`Asking ${name} for your plan…`}
          </Text>
        ) : left === null ? (
          <Text variant="title.2">{noLimitWords(pinned).title}</Text>
        ) : (
          <>
            <RollingNumber value={amount(left)} variant="numeric.display" accessibilityLabel={t`${leftAmount} Sparks left this week`} />
            <Text variant="subheadline" color="secondary">
              <Trans>Sparks left this week</Trans>
            </Text>
            <View style={styles.meter}>
              <SparksMeter percent={pct} height={8} />
            </View>
            <Text variant="footnote" color="secondary" style={styles.tabular}>
              {/* near the end the line says what's left itself ("About 9% … left"): no second percent */}
              {pct >= LOW_AT ? refillLine(plan, clockNow()) : t`${pct}% used · ${refillLine(plan, clockNow())}`}
            </Text>
          </>
        )}
        <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.explain}>
          {lastWordsTogether(t`Sparks measure the work ${name} does for you. Every reply and every errand uses some, and a longer errand uses more.`)}
        </Text>
      </View>

      {/* where the week went, on this page rather than one more tap away (an unlimited plan spends none to show) */}
      {limited ? <SparksUsageSection title={t`Where your Sparks went`} /> : null}

      {/* the sample's storage is not a number about anyone: a signed-in build leaves it out until storage is read */}
      {!storageKnown ? null : (
        <Group title={t`Storage`}>
          <View style={styles.storage} accessible accessibilityLabel={stored.label}>
            <Text variant="body" style={styles.tabular}>
              {stored.line}
            </Text>
            {stored.bar ? (
              <View style={[styles.bar, { backgroundColor: colors.bg.sunken }]}>
                <View style={[styles.barFill, { width: `${storagePct}%`, backgroundColor: colors.accent.solid }]} />
              </View>
            ) : null}
            {overage ? (
              <Text variant="footnote" color="secondary">
                {overageWords(overage)}
              </Text>
            ) : null}
          </View>
          {/* Drive has no tab: what the bar counts is one tap away */}
          <Row
            icon={{ ios: "folder", android: "folder", web: "folder" }}
            title={t`Drive`}
            line={t`Everything stored for you`}
            href="/drive"
            accessibilityHint={t`Opens your Drive`}
          />
        </Group>
      )}

      <PlanBilling
        surface={surface}
        open={open}
        plan={plan}
        products={side.kind === "read" && side.products.kind === "loaded" ? side.products.products : []}
        busy={busy}
        problem={problem}
        returned={returned}
        said={said}
        typing={typing}
        typed={typed}
        codeProblem={codeProblem}
        on={on}
      />
    </SettingsPage>
  );
}

/** What the billing part of the screen draws, and what its presses ask for: the screen holds the state and runs the flows, this draws them. */
export type PlanBillingProps = {
  surface: PlanSurface;
  open: OpenBilling | undefined;
  plan: Plan | undefined;
  /** The App Store's products, on the iPhone once they are read. */
  products: readonly StoreProduct[];
  busy: Busy | undefined;
  problem: BillingProblem | undefined;
  returned: string | undefined;
  said: Said | undefined;
  typing: boolean;
  typed: string;
  codeProblem: BillingProblem | undefined;
  on: {
    goTo: (kind: StripeDoor) => void;
    buy: (offer: BillingOffer) => void;
    restore: () => void;
    manage: () => void;
    retry: () => void;
    holdCode: () => void;
    dropCode: () => void;
    type: (text: string) => void;
    toggleCode: () => void;
  };
};

/** Everything of billing under Storage, as core/billing/plan-surface.ts chose it: "Your plan", the lines, the plans, Apple's ways and the code. */
export function PlanBilling({ surface, open, plan, products, busy, problem, returned, said, typing, typed, codeProblem, on }: PlanBillingProps) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const yourPlan = surface.yourPlan;
  const status = open === undefined || yourPlan === undefined ? undefined : statusLine(open, { portal: yourPlan.managePortal, apple: yourPlan.manageApple });
  const held = open === undefined ? undefined : codeLine(open);
  const used = open === undefined ? undefined : codeUsedLine(open);
  const firstMonth = open === undefined ? undefined : firstMonthOffer(open);
  const lineWords = {
    loading: APPLE_WORDS.loading,
    failed: APPLE_WORDS.productsFailed,
    "not-sold": APPLE_WORDS.notSold,
    taken: APPLE_WORDS.appleAccountTaken,
    offline: APPLE_WORDS.offline,
  } as const;
  return (
    <>
      {/* a paid plan: what it is and when it renews, and where it is managed: Stripe's portal, Apple's sheet, or only where it was bought */}
      {yourPlan !== undefined ? (
        <Group title={t`Your plan`} note={yourPlan.twice ? APPLE_WORDS.payingTwice : undefined}>
          {status === undefined ? null : <Row icon={CARD_ICON} title={status} accessibilityLabel={status} />}
          {used === undefined ? null : <Row icon={CODE_ICON} title={used} accessibilityLabel={used} />}
          {yourPlan.boughtOnWeb ? <Row icon={CARD_ICON} title={APPLE_WORDS.boughtOnWeb} accessibilityLabel={APPLE_WORDS.boughtOnWeb} /> : null}
          {yourPlan.managePortal ? (
            <Row
              icon={CARD_ICON}
              title={t`Manage plan`}
              tone="action"
              onPress={() => on.goTo("portal")}
              busy={busy === "portal"}
              accessibilityHint={t`Opens Stripe, where you change your plan, update your card or cancel`}
            />
          ) : null}
          {yourPlan.boughtOnIphone ? <Row icon={CARD_ICON} title={APPLE_WORDS.boughtOnIphone} accessibilityLabel={APPLE_WORDS.boughtOnIphone} /> : null}
          {yourPlan.boughtOnIphone ? <Row icon={CARD_ICON} title={APPLE_WORDS.manageApple} external onPress={() => openSite(APPLE_SUBSCRIPTIONS)} /> : null}
          {yourPlan.manageApple ? (
            <Row
              icon={CARD_ICON}
              title={t`Manage plan`}
              tone="action"
              onPress={on.manage}
              busy={busy === "manage-apple"}
              disabled={busy !== undefined && busy !== "manage-apple"}
              accessibilityHint={APPLE_WORDS.manageHint}
            />
          ) : null}
        </Group>
      ) : null}
      {problem !== undefined && busy === undefined ? <ErrorLine text={billingProblemLine(problem)} style={styles.problem} /> : null}
      {returned !== undefined && busy === undefined && problem === undefined ? (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.problem}>
          {returned}
        </Text>
      ) : null}
      {said !== undefined && busy === undefined ? (
        said.tone === "problem" ? (
          <ErrorLine text={said.text} style={styles.problem} />
        ) : (
          <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.problem}>
            {said.text}
          </Text>
        )
      ) : null}

      {/* the same heading-to-card spacing as Storage's group (6), and the cards a grid step apart */}
      {surface.cards !== undefined ? (
        <View style={styles.plans}>
          <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.plansTitle}>
            <Trans>Plans</Trans>
          </Text>
          <View style={styles.planList}>
            {surface.cards.list.map((card) => {
              const from = surface.cards?.from ?? "sample";
              const words = cardWords(card, from, plan, { products, offers: open?.offers });
              const yours = card.yours;
              // a code that still applies: Plus's card on the web says what the first month costs, and the full price after it
              const offer = from === "web" && card.tier === "plus" ? firstMonth : undefined;
              const price = offer === undefined ? words.price : t`${offer.first} first month`;
              const planLabel = words.name;
              const afterPrice = offer?.after ?? "";
              const codeName = open?.code?.code ?? t`Your code`;
              const detailLabel = [
                yours ? t`${planLabel}, your plan.` : t`${planLabel}.`,
                price === undefined ? "" : offer === undefined ? t`${price}.` : t`${price}, then ${afterPrice} a month.`,
                words.renews ?? "",
                words.sparks === "" ? "" : `${words.sparks}.`,
                `${words.storage}.`,
                words.line,
                card.soon ? t`Plus opens when Sylo launches.` : "",
              ]
                .filter((each) => each !== "")
                .join(" ");
              const offerOf: BillingOffer = card.tier === "plus" ? "plus_month" : "pro_month";
              const appleBusy = card.tier === "plus" ? "apple-plus" : "apple-pro";
              return (
                <View
                  key={card.tier}
                  accessible
                  accessibilityLabel={detailLabel}
                  // yours: a blue rim drawn inside (no border), so every card's words start on the same 16 pt edge
                  style={[styles.plan, { backgroundColor: colors.bg.surface }, yours && { boxShadow: `inset 0 0 0 1.5px ${colors.accent.border}` }]}
                >
                  <View style={styles.planHead}>
                    <Text variant="title.3" style={styles.planName}>
                      {words.name}
                    </Text>
                    {yours ? (
                      <View style={[styles.badge, { backgroundColor: colors.accent.subtle }]}>
                        <Text variant="caption.strong" style={{ color: colors.accent.text }}>
                          <Trans>Your plan</Trans>
                        </Text>
                      </View>
                    ) : null}
                    <View style={styles.spacer} />
                    {price === undefined ? null : (
                      <Text variant="headline" style={styles.tabular}>
                        {price}
                      </Text>
                    )}
                  </View>
                  {words.renews === undefined ? null : (
                    <Text variant="footnote" color="secondary">
                      {words.renews}
                    </Text>
                  )}
                  <Text variant="subheadline" style={styles.tabular}>
                    {words.sparks === "" ? words.storage : `${words.sparks} · ${words.storage}`}
                  </Text>
                  <Text variant="footnote" color="secondary">
                    {lastWordsTogether(words.line)}
                  </Text>
                  {offer === undefined ? null : (
                    <Text variant="footnote" color="secondary" style={styles.tabular}>
                      {t`Then ${afterPrice} a month. ${codeName} is applied.`}
                    </Text>
                  )}
                  {card.soon ? (
                    <Text variant="footnote" color="tertiary" style={styles.soon}>
                      <Trans>Plus opens when Sylo launches.</Trans>
                    </Text>
                  ) : null}
                  {/* the gradient commits once, on Plus; Pro is a plain button */}
                  {card.button === "get" ? (
                    <View style={styles.buy}>
                      <Button
                        variant={card.tier === "plus" ? "deep" : "soft"}
                        label={t`Get ${planLabel}`}
                        onPress={() => on.goTo(offerOf)}
                        loading={busy === offerOf}
                        disabled={busy !== undefined && busy !== offerOf}
                        accessibilityHint={t`Opens Stripe to pay`}
                      />
                    </View>
                  ) : null}
                  {/* Apple's sheet, with Apple's name and price on the card above it */}
                  {card.button === "subscribe" ? (
                    <View style={styles.buy}>
                      <Button
                        variant={card.tier === "plus" ? "deep" : "soft"}
                        label={APPLE_WORDS.subscribe}
                        onPress={() => on.buy(offerOf)}
                        loading={busy === appleBusy}
                        disabled={busy !== undefined && busy !== appleBusy}
                        accessibilityLabel={APPLE_WORDS.subscribeTo(planLabel)}
                        accessibilityHint={APPLE_WORDS.subscribeHint}
                      />
                    </View>
                  ) : null}
                  {/* Plus to Pro: Stripe's portal switches the plan and prorates it, so the button opens it on that switch */}
                  {card.button === "switch-portal" ? (
                    <View style={styles.buy}>
                      <Button
                        variant="soft"
                        label={t`Switch to Pro`}
                        onPress={() => on.goTo("switch")}
                        loading={busy === "switch"}
                        disabled={busy !== undefined && busy !== "switch"}
                        accessibilityHint={t`Opens Stripe, where you confirm the switch and see what it costs`}
                      />
                    </View>
                  ) : null}
                  {/* Plus to Pro on the iPhone: Pro bought through Apple, which upgrades the subscription at once */}
                  {card.button === "switch-apple" ? (
                    <View style={styles.buy}>
                      <Button
                        variant="soft"
                        label={t`Switch to Pro`}
                        onPress={() => on.buy("pro_month")}
                        loading={busy === "apple-pro"}
                        disabled={busy !== undefined && busy !== "apple-pro"}
                        accessibilityHint={APPLE_WORDS.switchHint}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      ) : null}

      {surface.line === "failed" ? <ErrorLine text={lineWords.failed} style={styles.problem} /> : null}
      {surface.line !== undefined && surface.line !== "failed" ? (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.problem}>
          {lineWords[surface.line]}
        </Text>
      ) : null}
      {surface.line === "failed" ? (
        <Group>
          <Row icon={RESTORE_ICON} title={t`Try again`} tone="action" onPress={on.retry} />
        </Group>
      ) : null}

      {/* the App Store's own ways: Restore purchases, and the Terms of Use and the Privacy Policy beside what it sells */}
      {surface.restore ? (
        <Group>
          <Row
            icon={RESTORE_ICON}
            title={APPLE_WORDS.restore}
            tone="action"
            onPress={on.restore}
            busy={busy === "restore"}
            disabled={busy !== undefined && busy !== "restore"}
            accessibilityHint={APPLE_WORDS.restoreHint}
          />
          <Row icon={TERMS} title={t`Terms of Use`} external onPress={() => openSite(SITE.terms)} />
          <Row icon={PRIVACY} title={t`Privacy Policy`} external onPress={() => openSite(SITE.privacy)} />
        </Group>
      ) : null}
      {/* the iPhone's rows to buy on the web, under Restore and the legal links, where surface.webRows says */}
      {surface.webRows && open !== undefined && WebRows !== undefined ? (
        <WebRows parts={{ group: Group, row: Row }} offers={open.offers} busy={busy} onOpen={on.goTo} />
      ) : null}

      {/* a creator's code: half off the first month of Plus, held on the account until it is used */}
      {surface.code ? (
        <Group>
          {held !== undefined ? (
            <Row icon={CODE_ICON} title={held} action={{ label: t`Remove`, name: t`Remove code`, onPress: on.dropCode, busy: busy === "code" }} />
          ) : (
            <Row icon={CODE_ICON} title={t`Have a code?`} expanded={typing} onPress={on.toggleCode} accessibilityHint={t`Enter a creator’s code`} />
          )}
          {codeProblem !== undefined && busy === undefined ? <ErrorLine text={billingProblemLine(codeProblem)} style={styles.codeProblem} /> : null}
          {held === undefined && typing ? (
            <View style={styles.code}>
              <Field
                label={t`Code`}
                value={typed}
                onChangeText={(text) => on.type(text.toUpperCase())}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={20}
                returnKeyType="done"
                onSubmitEditing={on.holdCode}
              />
              <Button variant="soft" size="compact" label={t`Apply`} loading={busy === "code"} onPress={on.holdCode} block={false} />
            </View>
          ) : null}
        </Group>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  // 16 in from the edge like every card on the page (the rows, Storage, the plans), 20 above and below
  hero: { marginTop: BLOCK_AIR, paddingHorizontal: 16, paddingVertical: 20, borderRadius: radius.card, borderCurve: "continuous", gap: 2 },
  meter: { marginTop: 14, marginBottom: 8 },
  tabular: { fontVariant: ["tabular-nums"] },
  explain: { marginTop: 14 },
  storage: { padding: 16, gap: 10 },
  bar: { height: 6, borderRadius: 3, overflow: "hidden" },
  barFill: { height: "100%", borderRadius: 3 },
  plans: { marginTop: 24 },
  plansTitle: { marginHorizontal: 16, marginBottom: 6 },
  planList: { gap: 12 },
  // the tiers' own radius (panel 28 for pricing tiers); yours carries a blue rim
  plan: { padding: 16, borderRadius: radius.panel, borderCurve: "continuous", gap: 4 },
  planHead: { flexDirection: "row", alignItems: "center", gap: 8 },
  planName: { flexShrink: 1 },
  badge: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: radius.full },
  spacer: { flex: 1 },
  soon: { marginTop: 4 },
  buy: { marginTop: 12 },
  problem: { marginTop: 12, marginHorizontal: 16 },
  code: { paddingHorizontal: 16, paddingBottom: 16, gap: 12 },
  codeProblem: { paddingHorizontal: 16, paddingVertical: 12 },
});
