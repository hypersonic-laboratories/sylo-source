/** Slack's screen: the pieces every layout of it is made of (the plate, the disclosure, the machine rows, the threads). */
import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";

import { LetterPlate } from "../Plate";
import { LEDE } from "../page-air";
import { Row, ToggleRow } from "../parts";
import type { Machine, SlackState, Thread } from "./model";

export const SLACK_INK = "#4A154B";

export function SlackPlate() {
  return <LetterPlate letter="S" ink={SLACK_INK} />;
}

/** The words the link's confirm step shows, fixed by the spec: what linking stores, what passes through Sylo's servers, what Slack can never approve. */
export function disclosure(s: Pick<SlackState, "handle" | "workspace">): string {
  const { handle, workspace } = s;
  return t`Linking stores that this Sylo account is ${handle} in ${workspace}. Messages you send Sylo in Slack pass through Sylo’s servers as plain text, as they already do at Slack, and replies are posted where you wrote. Nothing in Slack can approve a payment, a call or a Vault item.`;
}

/** The one-time code, spaced in fours; read out digit by digit. */
export function CodeRow({ code }: { code: string }) {
  const shown = `${code.slice(0, 4)} ${code.slice(4)}`;
  return (
    <Row
      title={t`Your code`}
      line={t`Type it where Slack asks. It works once.`}
      detail={shown}
      accessibilityLabel={t`Your code, ${code.split("").join(" ")}. Type it where Slack asks. It works once.`}
    />
  );
}

/** One machine's "Start Code sessions from Slack": this Mac's is a switch; another machine's can only be turned off from here (tightening applies from anywhere). */
export function MachineRow({ machine, onChange, busy }: { machine: Machine; onChange: (on: boolean) => void; busy?: boolean }) {
  const line = machine.here ? t`This Mac` : machine.on ? t`On. You can turn it off from here.` : t`Off. Turn it on at that Mac.`;
  if (!machine.here && !machine.on) {
    const { name } = machine;
    return <Row title={name} line={line} detail={t`Off`} accessibilityLabel={t`${name}: Start Code sessions from Slack is off. Turn it on at that Mac.`} />;
  }
  return <ToggleRow title={machine.name} line={line} value={machine.on} onChange={onChange} busy={busy} />;
}

export function ThreadRow({ thread }: { thread: Thread }) {
  const { title, machine: where, when } = thread;
  // not pressable: nothing opens the thread yet, and a row that says it opens Slack must not be a dead press
  return <Row title={title} line={t`${where} · ${when}`} />;
}

export const styles = StyleSheet.create({
  fill: { flex: 1 },
  lede: LEDE,
  spacer: { height: 8 },
});

export function Spacer() {
  return <View style={styles.spacer} />;
}
