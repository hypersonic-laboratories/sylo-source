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
 * - No purchase in this preview, so no Upgrade button: a button that can't buy is a placebo.
 *   Plus says when it opens. The deep gradient stays unspent until "Upgrade to Plus" is real
 *   (once per view, on that one CTA).
 * - No mascot near prices; amounts are static; numbers are tabular.
 *
 * Dev: /settings/plan?autoplay=spend (an errand spends 1.3M twice: the number rolls),
 * ?sparks=near|out, ?plan=max|free (the Sylo's own reading of the week, which names the refill time exactly).
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { MOCK } from "@/api";
import { type BillingProblem, billingProblemLine } from "@/core/billing/billing-client";
import { openStripe, returnTarget } from "@/core/billing/open-stripe";
import {
  canBuy,
  canManage,
  canSwitchToPro,
  checkoutReturnLine,
  codeLine,
  codeUsedLine,
  firstMonthOffer,
  looksLikeCode,
  statusLine,
} from "@/core/billing/plan-lines";
import { type Billing, type OpenBilling, useBilling } from "@/core/billing/use-billing";
import { listenForReturns, WindowReturn } from "@/core/billing/window-return";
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
import { ErrorLine, Group, Row, SettingsPage } from "./parts";
import { SparksMeter } from "./SparksMeter";
import { SparksUsageSection } from "./SparksUsageScreen";
import {
  amount,
  bytes,
  LOW_AT,
  PLANS,
  plansForSale,
  plansShown,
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

const PREVIEW_OFFERS = { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } } as const;

/** Dev, sample-data build: /settings/plan?billing=free|code|plus|ending|past_due draws billing open in that state (and nothing else: no call is made). */
function previewBilling(name: string | undefined): Billing | undefined {
  const ends = Date.now() + 30 * 86_400_000;
  const open = (state: Partial<OpenBilling>): Billing => ({
    kind: "open",
    state: { open: true, plan: "free", offers: PREVIEW_OFFERS, subscription: null, code: null, ...state },
  });
  switch (name) {
    case "free":
      return open({});
    case "code":
      return open({ code: { code: "JANE", applies: true } });
    case "plus":
      return open({ plan: "plus", subscription: { status: "active", periodEnd: ends, cancelAtPeriodEnd: false } });
    case "ending":
      return open({ plan: "plus", subscription: { status: "active", periodEnd: ends, cancelAtPeriodEnd: true } });
    case "past_due":
      return open({ plan: "plus", subscription: { status: "past_due", periodEnd: ends, cancelAtPeriodEnd: false } });
    default:
      return undefined;
  }
}

/** How long the router needs to put a first-rendered page's address up (measured: 5 ms; a margin for a slow device). */
const ROUTER_SETTLES_MS = 300;

export function PlanScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const params = useLocalSearchParams<{ autoplay?: string; sparks?: string; plan?: string; billing?: string; checkout?: string }>();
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
  const storagePct = storage.limit ? Math.min(100, (storage.used / storage.limit) * 100) : 0;

  // Billing: closed (a 404, `{ open: false }`, no session) leaves this screen exactly as it was before; open adds Stripe's amounts and the ways to buy
  const api = useSession((s) => s.billing);
  const { billing, reread } = useBilling(api, __DEV__ && MOCK ? previewBilling(params.billing) : undefined);
  const open = billing.kind === "open" ? billing.state : undefined;
  const [busy, setBusy] = useState<"plus_month" | "pro_month" | "portal" | "code" | undefined>(undefined);
  // a problem with Stripe's page or the plan (shown above the plans) and one with the code (shown in the code's own group, where the person is looking)
  const [problem, setProblem] = useState<BillingProblem | undefined>(undefined);
  const [codeProblem, setCodeProblem] = useState<BillingProblem | undefined>(undefined);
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
  const goTo = async (kind: "plus_month" | "pro_month" | "portal") => {
    if (api === undefined || going.current) return;
    going.current = true;
    setBusy(kind);
    setProblem(undefined);
    setReturned(undefined);
    let leavingFor = false;
    try {
      const page = kind === "portal" ? await api.portal(returnTarget()) : await api.checkout(kind, returnTarget());
      if (!page.ok) {
        setProblem(page.problem);
        return;
      }
      const opened = await openStripe(page.value);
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

  const buying = open !== undefined && canBuy(open);
  const status = open === undefined ? undefined : statusLine(open);
  const held = open === undefined ? undefined : codeLine(open);
  const used = open === undefined ? undefined : codeUsedLine(open);
  const firstMonth = open === undefined ? undefined : firstMonthOffer(open);
  const switching = open !== undefined && canSwitchToPro(open);

  return (
    <SettingsPage
      title={t`Plan & Sparks`}
      footer={
        MOCK && !live
          ? t`A sample plan, so you can see how Sparks work. Nothing is charged in this preview.`
          : open === undefined
            ? t`Nothing is charged for now, and what you haven’t used doesn’t carry over.`
            : t`What you haven’t used doesn’t carry over.`
      }
    >
      {/* the balance, and the same meter as Settings' card */}
      <View style={[styles.hero, { backgroundColor: colors.bg.surface }]}>
        {plan === undefined || left === undefined ? (
          <Text variant="body" color="secondary" accessibilityLiveRegion="polite">
            {t`Asking ${name} for your plan…`}
          </Text>
        ) : left === null ? (
          <Text variant="title.2">
            <Trans>Unlimited with your own keys</Trans>
          </Text>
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
          <View
            style={styles.storage}
            accessible
            accessibilityLabel={storage.limit ? t`Storage: ${usedBytes} of ${limitBytes}` : t`Storage: ${usedBytes} of unlimited`}
          >
            <Text variant="body" style={styles.tabular}>
              {storage.limit ? t`${usedBytes} of ${limitBytes}` : t`${usedBytes} of your own disk`}
            </Text>
            <View style={[styles.bar, { backgroundColor: colors.bg.sunken }]}>
              <View style={[styles.barFill, { width: `${storagePct}%`, backgroundColor: colors.accent.solid }]} />
            </View>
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

      {/* a paid plan: what it is and when it renews, and Stripe's portal for the card, the invoices, switching and cancelling */}
      {RELEASE.store.plans && open !== undefined && canManage(open) ? (
        <Group title={t`Your plan`}>
          {status === undefined ? null : <Row icon={CARD_ICON} title={status} accessibilityLabel={status} />}
          {used === undefined ? null : <Row icon={CODE_ICON} title={used} accessibilityLabel={used} />}
          <Row
            icon={CARD_ICON}
            title={t`Manage plan`}
            tone="action"
            onPress={() => void goTo("portal")}
            busy={busy === "portal"}
            accessibilityHint={t`Opens Stripe, where you change your plan, update your card or cancel`}
          />
        </Group>
      ) : null}
      {problem !== undefined && busy === undefined ? <ErrorLine text={billingProblemLine(problem)} style={styles.problem} /> : null}
      {returned !== undefined && busy === undefined && problem === undefined ? (
        <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite" style={styles.problem}>
          {returned}
        </Text>
      ) : null}

      {/* the same heading-to-card spacing as Storage's group (6), and the cards a grid step apart */}
      {RELEASE.store.plans ? (
        <View style={styles.plans}>
          <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.plansTitle}>
            <Trans>Plans</Trans>
          </Text>
          <View style={styles.planList}>
            {(open !== undefined ? plansForSale(plan, open.offers) : plan === undefined ? PLANS : plansShown(plan)).map((p) => {
              const yours = p.tier === (open?.plan ?? plan?.tier);
              // a code that still applies: Plus's card says what the first month costs, and the full price after it
              const offer = p.tier === "plus" ? firstMonth : undefined;
              const price = p.price === "" ? t`Not available right now` : offer === undefined ? p.price : t`${offer.first} first month`;
              const planLabel = p.name;
              const afterPrice = offer?.after ?? "";
              const codeName = open?.code?.code ?? t`Your code`;
              const detailLabel = [
                yours ? t`${planLabel}, your plan.` : t`${planLabel}.`,
                offer === undefined ? t`${price}.` : t`${price}, then ${afterPrice} a month.`,
                `${p.sparks}.`,
                `${p.storage}.`,
                p.line,
                p.tier === "plus" && !yours && open === undefined ? t`Plus opens when Sylo launches.` : "",
              ]
                .filter((each) => each !== "")
                .join(" ");
              const sells = buying && (p.tier === "plus" || p.tier === "pro") && p.price !== "";
              const moves = switching && p.tier === "pro" && p.price !== "";
              return (
                <View
                  key={p.tier}
                  accessible
                  accessibilityLabel={detailLabel}
                  // yours: a blue rim drawn inside (no border), so every card's words start on the same 16 pt edge
                  style={[styles.plan, { backgroundColor: colors.bg.surface }, yours && { boxShadow: `inset 0 0 0 1.5px ${colors.accent.border}` }]}
                >
                  <View style={styles.planHead}>
                    <Text variant="title.3" style={styles.planName}>
                      {p.name}
                    </Text>
                    {yours ? (
                      <View style={[styles.badge, { backgroundColor: colors.accent.subtle }]}>
                        <Text variant="caption.strong" style={{ color: colors.accent.text }}>
                          <Trans>Your plan</Trans>
                        </Text>
                      </View>
                    ) : null}
                    <View style={styles.spacer} />
                    <Text variant="headline" style={styles.tabular}>
                      {price}
                    </Text>
                  </View>
                  <Text variant="subheadline" style={styles.tabular}>
                    {`${p.sparks} · ${p.storage}`}
                  </Text>
                  <Text variant="footnote" color="secondary">
                    {lastWordsTogether(p.line)}
                  </Text>
                  {offer === undefined ? null : (
                    <Text variant="footnote" color="secondary" style={styles.tabular}>
                      {t`Then ${afterPrice} a month. ${codeName} is applied.`}
                    </Text>
                  )}
                  {p.tier === "plus" && !yours && open === undefined ? (
                    <Text variant="footnote" color="tertiary" style={styles.soon}>
                      <Trans>Plus opens when Sylo launches.</Trans>
                    </Text>
                  ) : null}
                  {/* the gradient commits once, on Plus; Pro is a plain button */}
                  {sells ? (
                    <View style={styles.buy}>
                      <Button
                        variant={p.tier === "plus" ? "deep" : "soft"}
                        label={t`Get ${planLabel}`}
                        onPress={() => void goTo(p.tier === "plus" ? "plus_month" : "pro_month")}
                        loading={busy === (p.tier === "plus" ? "plus_month" : "pro_month")}
                        disabled={busy !== undefined && busy !== (p.tier === "plus" ? "plus_month" : "pro_month")}
                        accessibilityHint={t`Opens Stripe to pay`}
                      />
                    </View>
                  ) : null}
                  {/* Plus to Pro: Stripe's portal switches the plan and prorates it, so the button opens it */}
                  {moves ? (
                    <View style={styles.buy}>
                      <Button
                        variant="soft"
                        label={t`Switch to Pro`}
                        onPress={() => void goTo("portal")}
                        loading={busy === "portal"}
                        disabled={busy !== undefined && busy !== "portal"}
                        accessibilityHint={t`Opens Stripe, where you confirm the switch and see what it costs`}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        </View>
      ) : null}

      {/* a creator's code: half off the first month of Plus, held on the account until it is used */}
      {RELEASE.store.plans && buying ? (
        <Group>
          {held !== undefined ? (
            <Row icon={CODE_ICON} title={held} action={{ label: t`Remove`, name: t`Remove code`, onPress: () => void dropCode(), busy: busy === "code" }} />
          ) : (
            <Row
              icon={CODE_ICON}
              title={t`Have a code?`}
              expanded={typing}
              onPress={() => {
                setTyping(!typing);
                setCodeProblem(undefined);
              }}
              accessibilityHint={t`Enter a creator’s code`}
            />
          )}
          {codeProblem !== undefined && busy === undefined ? <ErrorLine text={billingProblemLine(codeProblem)} style={styles.codeProblem} /> : null}
          {held === undefined && typing ? (
            <View style={styles.code}>
              <Field
                label={t`Code`}
                value={typed}
                onChangeText={(text) => setTyped(text.toUpperCase())}
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={20}
                returnKeyType="done"
                onSubmitEditing={() => void holdCode()}
              />
              <Button variant="soft" size="compact" label={t`Apply`} loading={busy === "code"} onPress={() => void holdCode()} block={false} />
            </View>
          ) : null}
        </Group>
      ) : null}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  // 16 in from the edge like every card on the page (the rows, Storage, the plans), 20 above and below
  hero: { marginTop: 8, paddingHorizontal: 16, paddingVertical: 20, borderRadius: radius.card, borderCurve: "continuous", gap: 2 },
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
