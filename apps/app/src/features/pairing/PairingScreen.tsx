/**
 * Add a device and Use another device, one screen: a signed-in device adding another (`add`) and a new device using one on the account
 * (`use`) say the same words in the same order, whatever the platform. No choice to begin: a phone opens its camera at once (the route does,
 * with Show a code instead under it) and anything else shows its own code at once (the route starts it), with Scan instead where a camera
 * exists and Type a code where none does; then the field, if the person types; then the approval sheet on the signed-in side; then done or why not.
 * Everything comes from `useJoinPairing` or `useApprovePairing` (src/core/pairing/use-pairing.ts); it decides nothing.
 */
import { t } from "@lingui/core/macro";
import { View } from "react-native";

import type { ApprovePairingState, JoinPairingState } from "@/core/pairing/use-pairing";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DeclineButton, Text } from "@/ui";

import { ApprovalSheet } from "./ApprovalSheet";
import { PairActions, PairShell } from "./PairShell";
import { ASKED, endedAction, PAIR, type PairSide, showingChoice } from "./pair-words";
import { CodeShown, DoneMark, TypeCode, Waiting } from "./parts";

export type PairState = JoinPairingState | ApprovePairingState;

export interface PairingScreenProps {
  readonly side: PairSide;
  readonly state: PairState;
  readonly onLeave: () => void;
  /** Where this device has a camera: Scan a code is offered, and the route opens the scanner. */
  readonly onScan?: (() => void) | undefined;
  /** Where Devices is: what an ending that only Devices can mend offers (a fifth computer), instead of starting again. */
  readonly onDevices?: (() => void) | undefined;
  /**
   * Opened from a join notice (a device asked to join): the first page says so, and offers to scan or type the code the asking device
   * shows, or Not mine. Showing a code of this device's isn't offered: the asking device shows one.
   */
  readonly asked?: boolean;
  /** Where the screen has a first page of its own (Add a device's, AddIntro): Back from a code on show or the field goes there, not out. */
  readonly onBackToStart?: (() => void) | undefined;
}

/** The steps the approval sheet draws, for what is asking. */
const SHEET_STEPS: ReadonlySet<string> = new Set(["asking", "approving", "adding", "added", "ended"]);

function isApprover(state: PairState): state is ApprovePairingState {
  return "approve" in state;
}

export function PairingScreen({ side, state, onLeave, onScan, onDevices, asked = false, onBackToStart }: PairingScreenProps) {
  useLanguageUpdates();
  const back = onBackToStart ?? onLeave;
  const title = PAIR.title[side];
  // a pairing that ended starts over where it began: the camera again on a phone that scanned, else a new code or the field
  const rescan = onScan !== undefined && state.role !== "show";
  const again = rescan ? onScan : state.retry;
  const againLabel = rescan ? PAIR.scanAgain : PAIR.tryAgain;
  // an ending only Devices can mend offers Devices, not another try that would end the same way
  const toDevices = state.step === "ended" && endedAction(state.ended?.code, onDevices !== undefined) === "devices" ? onDevices : undefined;
  if (!state.isAvailable) {
    return <PairShell title={title} line={PAIR.cannot[side]} onBack={onLeave} footer={<Button label={PAIR.back} variant="secondary" onPress={onLeave} />} />;
  }
  if (isApprover(state) && state.asking !== undefined && SHEET_STEPS.has(state.step) && !(state.step === "ended" && state.asking.kind === "device")) {
    return (
      <ApprovalSheet
        view={{
          step: state.step,
          length: state.length,
          ...(state.guests === true ? { guests: true as const } : {}),
          ...(state.access === undefined ? {} : { access: state.access }),
          ...(state.computer === undefined ? {} : { computer: state.computer }),
          ...(state.talk === undefined ? {} : { talk: state.talk }),
          problem: state.problem,
          ended: state.ended,
          ...(state.words ? { words: state.words } : {}),
        }}
        onChoose={state.choose}
        onAccess={state.chooseAccess}
        onName={state.nameComputer}
        onTalk={state.chooseTalk}
        onApprove={state.approve}
        onDecline={state.decline}
        onDone={onLeave}
        {...(state.step === "ended" && state.ended?.code !== "declined" ? { onRetry: again, retryLabel: againLabel } : {})}
      />
    );
  }
  switch (state.step) {
    case "idle":
      if (asked && side === "add") {
        return (
          <PairShell
            title={ASKED.title}
            line={ASKED.line(onScan !== undefined)}
            onBack={onLeave}
            footer={
              <PairActions>
                {onScan ? (
                  <Button label={ASKED.scan} onPress={onScan} accessibilityHint={t`Opens the camera, to scan the code the other device shows`} />
                ) : null}
                <Button label={ASKED.type} {...(onScan ? { variant: "secondary" as const } : {})} onPress={state.type} />
                <DeclineButton label={ASKED.notMine} onPress={onLeave} />
              </PairActions>
            }
          >
            <Text variant="footnote" color="tertiary" align="center">
              {ASKED.notYou}
            </Text>
          </PairShell>
        );
      }
      // the route has started this device's code or opened the camera: this is the moment between
      return (
        <PairShell centered>
          <Waiting line="" />
        </PairShell>
      );
    case "starting":
      return (
        <PairShell onBack={back}>
          <Waiting line="" />
        </PairShell>
      );
    case "showing": {
      // a camera scans the other device's code; with none (a Mac, a browser's sign-in), the person types it instead
      const other = showingChoice(onScan, state.type);
      return (
        <PairShell
          title={state.link ? PAIR.showQr : PAIR.showCode}
          onBack={back}
          footer={<Button label={other.label} variant="secondary" onPress={other.onPress} accessibilityHint={other.hint} />}
        >
          <CodeShown code={state.code ?? ""} {...(state.link ? { link: state.link } : {})} />
        </PairShell>
      );
    }
    case "typing":
      return (
        <PairShell
          title={PAIR.typeTitle}
          line={PAIR.typeLine}
          onBack={back}
          footer={
            <PairActions>
              <Button label={t`Continue`} onPress={state.submit} dimmed={state.typed.trim() === ""} />
              {onScan ? <Button label={PAIR.scanInstead} variant="ghost" onPress={onScan} /> : null}
            </PairActions>
          }
        >
          <TypeCode typed={state.typed} problem={state.typedProblem} onType={state.setTyped} onSubmit={state.submit} focus button={false} />
        </PairShell>
      );
    case "finding":
      return (
        <PairShell centered>
          <Waiting line={PAIR.checking} />
        </PairShell>
      );
    case "waiting":
      return (
        <PairShell centered>
          <Waiting line={side === "add" ? PAIR.waitingToAdd : PAIR.approveThere} />
        </PairShell>
      );
    case "adding":
    case "joining":
      return (
        <PairShell centered>
          <Waiting line={PAIR.adding[side]} />
        </PairShell>
      );
    case "joined":
    case "added":
      return (
        <PairShell
          centered
          title={state.step === "joined" ? PAIR.joined : PAIR.added}
          footer={state.step === "added" ? <Button label={t`Done`} onPress={onLeave} /> : undefined}
        >
          <DoneMark />
        </PairShell>
      );
    case "ended":
      return (
        <PairShell
          title={title}
          line={state.ended?.line ?? ""}
          onBack={onLeave}
          footer={
            <PairActions>
              <Button label={toDevices === undefined ? againLabel : PAIR.openDevices} onPress={toDevices ?? again} />
              <DeclineButton label={PAIR.notNow} onPress={onLeave} />
            </PairActions>
          }
        />
      );
    default:
      return <View />;
  }
}
