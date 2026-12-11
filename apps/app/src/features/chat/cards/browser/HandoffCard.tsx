/**
 * HandoffCard ("Your turn"): a step in the live browser only a person can do (a check that
 * you're a person, a bank's own confirm). You take control, do it, hand it back; Sylo goes on.
 *
 *   ╭──────────────────────────────────────╮  radius 28 (`panel`: it asks), the needs-you beam
 *   │ (◎) Sylo needs you for a moment      │  while it waits (it moves only when it owns the light)
 *   │     (A) on aircanada.com             │
 *   │ aircanada.com wants to check you’re  │  the reason, as the site asks it
 *   │ a person.                            │
 *   │ ◎ You’ll get control of Sylo’s     │   (the browser the task runs in: the person's own Chrome by its name)
 *   │   browser. Sylo waits, then goes on. │
 *   │ [          Take control          ] │  heavy: takeWheel, then the live view, in control; none where no view opens
 *   │ [             Not now              ] │  equal size and ease; no haptic
 *   ╰──────────────────────────────────────╯
 *
 *   done:      ✓ You took control and handed it back
 *   with note: ✓ You handed it back: “Ticked the box. All yours.”   (about 60 characters, then …)
 *   carried on: ✓ Sylo carried on.    (answered without the wheel ever changing hands: it never says you took it)
 *   declined:  – You said not now. Sylo stopped here.
 *   stopped:   – Sylo stopped here.        (Stop while it still waited on you, or while you held control)
 *
 * - The one arrival that buzzes (`warning`), once, only when it arrives fresh while Chat is on screen
 *   and the app is in front.
 * - A step that waits on the Vault, on a browser's web login, is asked here and nowhere else (./vault-step.ts): below Transcendence this card, whose "Sign in"
 *   opens this browser's key page sheet (after an unlock when it is locked), or, where this browser can't open the Vault, plain words and "Not now"; no line names
 *   a phone, a Mac or another computer. At Transcendence it draws nothing: a quiet line elsewhere, and the edge ends the step (Not now declines).
 * - "Not now" answers `declined`; the live view answers `done` when you hand back (by the button or by
 *   closing it while you hold control), so Sylo is never left waiting.
 * - No mascot here: the header's presence takes the needs-you pose.
 */

import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { haptic, useScreenFocused } from "@/design";
import { useHosts } from "@/features/yourmac/live";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { HandoffRequest } from "@/mock/cards/types";
import { useSession } from "@/session/session";
import { Text } from "@/ui";
import { useTurnPlace } from "../../browser/live/use-place";
import { openBrowser, sessionTurn } from "../../browser/session";
import { useOwnsLight } from "../../light";
import { useChat } from "../../store";
import { CardShell } from "../CardShell";
import { HonestLine } from "../HonestLine";
import { Actions, CardHead } from "../parts";
import { FRESH_CARD, type RequestCardProps } from "../props";
import { REQUEST_ART } from "../requests/art";
import { handoffNote } from "./handoff-note";
import { handoffOutcome, handoffReceipts } from "./handoff-outcome";
import { openOwningChat } from "./own-chat";
import { useVaultStep } from "./vault-step";

/** Dev only: headless scripts press the card's real controls. */
export const handoffDev = { take: () => {}, decline: () => {} };

export function HandoffCard({ turn, request, at, answer, name }: RequestCardProps<HandoffRequest>) {
  useLanguageUpdates();
  const [fresh] = useState(() => !answer && Date.now() - at < FRESH_CARD);
  const focused = useScreenFocused();
  const moving = useOwnsLight("approval", turn.id, request.id);
  // the turn holding the session now (Sylo may have gone on in a newer one)
  const live = useChat((s) => {
    const t = sessionTurn(s.items, turn.id);
    return !!t?.browser && !t.browser.closedAt;
  });
  const note = turn.browser?.handedBack?.note;
  // the person's own Chrome, when the task runs there: the card names it and a browser's web login has no key to open it
  const hostId = useChat((s) => (sessionTurn(s.items, turn.id) ?? turn).browser?.hostId);
  const place = useTurnPlace(turn);
  const hosts = useHosts();
  const grants = useSession((st) => st.sealedView);
  const label = hostId === undefined ? undefined : (grants?.computer(hostId)?.label ?? hosts.find((h) => h.hostId === hostId)?.label);

  // a browser's web login holds no key of its own, but its key page can sign in here (client protocol, rule 915): the ask is on this computer below
  // Transcendence and nothing at it. The one module decides; this card only draws it.
  const vault = useVaultStep({ id: request.id, vault: request.vault, site: request.site, at, run: turn.browser?.run }, { own: place === "chrome", label });
  const quiet = !answer && vault?.quiet === true;

  // the one arrival that buzzes: fresh, on Chat, in front (once; seeded cards sit still); a card that was quiet buzzes when it first appears
  const [buzzed] = useState(() => fresh && !quiet && focused && AppState.currentState === "active");
  useEffect(() => {
    if (buzzed) haptic("warning");
  }, [buzzed]);
  const wasQuiet = useRef(quiet);
  useEffect(() => {
    if (wasQuiet.current && !quiet && !answer && focused && AppState.currentState === "active") haptic("warning");
    wasQuiet.current = quiet;
  }, [quiet, answer, focused]);

  const take = () => {
    // the card's chat first: a task's hand-over is taken from the chat that owns it
    openOwningChat(turn.browser?.run);
    const holder = sessionTurn(useChat.getState().items, turn.id) ?? turn;
    useChat.getState().takeWheel(holder.id);
    openBrowser(holder.id, { control: true });
  };
  const decline = () => useChat.getState().answer(turn.id, request.id, "declined");

  useEffect(() => {
    if (!__DEV__ || answer) return;
    handoffDev.take = () => {
      haptic("heavy");
      take();
    };
    handoffDev.decline = decline;
    return () => {
      handoffDev.take = () => {};
      handoffDev.decline = () => {};
    };
  });

  // a stop ends a hand-over still waiting, or one whose wheel you still held (a real task's answer says so): never as handed back; and "took the
  // wheel" is said only when the wheel changed hands (the record of a hand-back)
  const handedBack = useChat((s) => (sessionTurn(s.items, turn.id) ?? turn).browser?.handedBack !== undefined);
  const outcome = handoffOutcome({ answer, stoppedTurn: turn.phase === "stopped", handedBack, note });
  const site = request.site?.domain;
  const title = t`${name} needs you for a moment`;
  const line = handoffNote({ live, vault, place, label, name });
  const reason = line.reason ?? request.reason;
  if (quiet) return null;
  return (
    <CardShell
      outcome={outcome}
      receipts={handoffReceipts(name, note)}
      fresh={fresh}
      beam={{ active: true, moving }}
      glass
      accessibilityLabel={site ? t`${title} on ${site}. ${reason}` : t`${title}. ${reason}`}
    >
      <CardHead title={title} site={request.site} art={REQUEST_ART.browser} />
      <Text variant="subheadline" lineBreakStrategyIOS="push-out">
        {reason}
      </Text>
      <Actions
        primary={
          line.take ? { label: t`Take control`, onPress: take, haptic: "heavy", hint: t`Opens ${{ opens: line.opens }} with you in control` } : undefined
        }
        notNow={decline}
        notNowHint={t`${name} stops here.`}
      />
      <HonestLine text={line.text} />
    </CardShell>
  );
}
