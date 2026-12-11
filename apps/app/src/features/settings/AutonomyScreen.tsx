/**
 * Settings → Autonomy (the route is /settings/autonomy): how much your Sylo does before it asks you. One page, three parts, each
 * saying what it does:
 *
 *   ◯ 🐢 Conservative    Asks before it starts work or changes what it keeps       one card, a row per level (./AutonomyLevels): the level your
 *   ● 🏃 Proactive       Gets on with it; sending or paying needs your yes         Sylo holds and enforces is checked (features/autonomy;
 *   ◯ ✨ Transcendence   Acts first, tells you after; only payments and Vault …    client protocol, rules 222 to 233)
 *   Phone calls without asking                        only at Transcendence, or while a signed envelope is still held
 *   ┌ Signed · Until Jan 20 · 1 of 3 used today   Sign ┐
 *   │ Most calls a day            − 3 +                 │
 *   │ Longest call                − 10 min +            │
 *   └───────────────────────────────────────────────────┘
 *   Advanced                                          Tasks at once (./AdvancedGroup), where your Sylo takes it
 *
 * - A change to the level is sent at once (no Done); what it came to is said under the card (./AutonomyLevels).
 * - Connectors are not listed here: what each may do is set in Connectors, its own page.
 * - Transcendence: choosing it signs the envelope with a presence key (Face ID, a fingerprint, the passcode), its calls at the limits shown;
 *   choosing another level withdraws it (client protocol, rules 719 and 720; features/autonomy/envelope.ts). Changed limits are signed with
 *   Sign, never on each tap. A call shares only your name and what it is about, and is never in a cloned voice: both are signed as off, so the
 *   page has no switches for them.
 *
 * Dev: /settings/autonomy?state=<features/autonomy/dev.ts's states> (never, conservative, offline, busy, …) ·
 * &calls=envelope|expired|ready (the envelope).
 */
import { t } from "@lingui/core/macro";
import type { CallCaps } from "@sylo/crypto";
import { useLocalSearchParams } from "expo-router";
import { useEffect, useState } from "react";

import { useAutonomyStandIn } from "@/features/autonomy/dev";
import { CAP_BOUNDS, capsChanged, capsOf, envelopeLine, isCallsNote, levelMove, signWords } from "@/features/autonomy/envelope";
import { useAutonomySource, useAutonomyState } from "@/features/autonomy/use-autonomy";
import { CallsSoonSheet } from "@/features/calls/CallsSoonSheet";
import { useSampleCallsRoute } from "@/features/calls/dev";
import { useCallsComingSoon, useCallsLive } from "@/features/calls/live";
import { useCalls } from "@/features/calls/store";
import { useLanguageUpdates } from "@/i18n/Provider";
import { type Autonomy, sentenceCase, useAgentName } from "@/state/onboarding";

import { AdvancedGroup } from "./AdvancedGroup";
import { AutonomyLevels } from "./AutonomyLevels";
import { StepperRow } from "./controls";
import { ErrorLine, Group, QuietLine, Row, SettingsPage } from "./parts";
import { TAB } from "./shell/tabs";
import { CALLS_SOON } from "./soon";

const CALL_ICON = TAB.phone.icon;

/** Dev: `?state=<name>` puts up the autonomy level's stand-in (features/autonomy/dev.ts) while the page is open. */
export function useAutonomyDev() {
  useAutonomyStandIn(useLocalSearchParams<{ state?: string }>().state);
}

export function AutonomyScreen() {
  useLanguageUpdates();
  const name = useAgentName();
  const params = useLocalSearchParams<{ calls?: string }>();
  useAutonomyDev();
  useSampleCallsRoute(params.calls);
  const autonomy = useAutonomyState(useAutonomySource());
  const level = autonomy.doing?.level ?? autonomy.shown?.level;
  const envelope = useCalls((s) => s.envelope);
  const [signProblem, setSignProblem] = useState<string | null>(null);
  const callsLive = useCallsLive();
  const callsSoon = useCallsComingSoon();
  const [callsSheet, setCallsSheet] = useState(false);
  const sign = async (caps: CallCaps) => {
    setSignProblem(null);
    const sent = await useCalls.getState().signEnvelope({ ...caps, own: false, share: false });
    if (!sent.ok) setSignProblem(signWords(sent.reason) ?? null);
  };
  // Transcendence signs the envelope at the person's yes; any other level takes it back (a card asks for every call again)
  const chosen = (next: Autonomy) => {
    // calls coming soon: there is no envelope to sign or take back (the edge holds none for this account)
    if (callsSoon) return;
    const move = levelMove(next, useCalls.getState().envelope);
    if (move === "sign") void sign(capsOf(useCalls.getState().envelope));
    else if (move === "withdraw") void useCalls.getState().withdrawEnvelope();
  };
  return (
    <SettingsPage title={t`Autonomy`}>
      <AutonomyLevels onChoose={chosen} />

      {callsLive && (level === "transcendence" || (envelope !== undefined && envelope.state !== "none")) ? (
        <CallsOnTheirOwn name={name} onSign={(caps) => void sign(caps)} problem={signProblem} />
      ) : null}
      {callsSoon && level === "transcendence" ? (
        <Group title={t`Phone calls without asking`}>
          <Row
            icon={CALL_ICON}
            title={t`Phone calls`}
            detail={CALLS_SOON.detail}
            soon
            onPress={() => setCallsSheet(true)}
            accessibilityHint={CALLS_SOON.hint}
          />
        </Group>
      ) : null}
      {callsSheet ? <CallsSoonSheet onClose={() => setCallsSheet(false)} /> : null}

      <AdvancedGroup />
    </SettingsPage>
  );
}

/** The envelope's call part: how it stands, and the limits it places calls within, signed with Sign. */
function CallsOnTheirOwn({ name, onSign, problem }: { name: string; onSign: (caps: CallCaps) => void; problem: string | null }) {
  useLanguageUpdates();
  const envelope = useCalls((s) => s.envelope);
  const op = useCalls((s) => s.envelopeOp);
  const [caps, setCaps] = useState<CallCaps>(() => ({ ...capsOf(envelope), own: false, share: false }));
  // a new envelope (signed here or on another device) is what the limits show from then on
  useEffect(() => setCaps({ ...capsOf(envelope), own: false, share: false }), [envelope]);
  const changed = capsChanged(envelope, caps);
  const signed = envelope?.state === "active";
  const Name = sentenceCase(name);
  return (
    <>
      <Group
        title={t`Phone calls without asking`}
        note={t`${Name} calls within these limits without asking and shares only your name and what the call is about. Past them, it waits for you.`}
      >
        <Row
          key="state"
          title={signed && !changed ? t`Signed` : signed ? t`Limits changed` : t`Not signed`}
          line={envelopeLine(envelope, Date.now())}
          action={changed || !signed ? { label: t`Sign`, onPress: () => onSign(caps), busy: op.busy } : undefined}
        />
        <StepperRow
          key="per-day"
          title={t`Most calls a day`}
          value={caps.perDay}
          words={`${caps.perDay}`}
          min={CAP_BOUNDS.perDay.min}
          max={CAP_BOUNDS.perDay.max}
          onChange={(perDay) => setCaps({ ...caps, perDay })}
        />
        <StepperRow
          key="minutes"
          title={t`Longest call`}
          value={caps.minutes}
          words={t`${caps.minutes} min`}
          min={CAP_BOUNDS.minutes.min}
          max={CAP_BOUNDS.minutes.max}
          onChange={(minutes) => setCaps({ ...caps, minutes })}
        />
      </Group>
      {(problem ?? op.problem) ? (
        isCallsNote((problem ?? op.problem) as string) ? (
          <QuietLine text={(problem ?? op.problem) as string} />
        ) : (
          <ErrorLine text={(problem ?? op.problem) as string} />
        )
      ) : null}
    </>
  );
}
