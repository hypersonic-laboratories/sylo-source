/**
 * What the ⋯ of a request or question card opens, on both sides' cards (the people spec, rule 70): Mute, Report and Block, drawn from its state alone. Block asks once
 * more, under its row, as on the contact's page. Someone who isn't a contact any more can still be reported and blocked (rule 1 blocks any account); a mute is of a
 * contact alone. A web device blocks nobody (rule 51).
 */
import { StyleSheet, View } from "react-native";
import { ErrorLine, type Glyph, Group, Row } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, DetailSheet, Text } from "@/ui";
import { BLOCK_GLYPH, REPORT_GLYPH } from "../PeopleParts";
import { PEOPLE_WORDS } from "../people-words";
import { REQUEST_WORDS } from "./request-words";

const MUTE_GLYPH: Glyph = { ios: "bell.slash", android: "notifications_off", web: "notifications_off" };
const UNMUTE_GLYPH: Glyph = { ios: "bell", android: "notifications", web: "notifications" };

export interface RequestMenuState {
  readonly name: string | undefined;
  /** Whether they are one of the person's contacts now. */
  readonly contact: boolean;
  readonly muted: boolean;
  /** Whether this device may block. */
  readonly canBlock: boolean;
  /** Block was pressed and waits for the yes under it. */
  readonly confirming: boolean;
  readonly busy: "mute" | "block" | undefined;
  readonly error: string | undefined;
}

export interface RequestMenuProps {
  readonly state: RequestMenuState;
  readonly onMute: (mute: boolean) => void;
  readonly onReport: () => void;
  /** Asks about a block, or puts the question away. */
  readonly onAskBlock: (ask: boolean) => void;
  readonly onBlock: () => void;
  readonly onClose: () => void;
}

export function RequestMenu({ state, onMute, onReport, onAskBlock, onBlock, onClose }: RequestMenuProps) {
  useLanguageUpdates();
  const name = state.name ?? PEOPLE_WORDS.someone();
  return (
    <DetailSheet label={name} onDismiss={onClose}>
      <Group flush>
        {state.contact ? (
          <Row
            icon={state.muted ? UNMUTE_GLYPH : MUTE_GLYPH}
            title={state.muted ? REQUEST_WORDS.unmute() : REQUEST_WORDS.mute()}
            {...(state.muted ? {} : { line: REQUEST_WORDS.muteLine() })}
            busy={state.busy === "mute"}
            onPress={() => onMute(!state.muted)}
          />
        ) : null}
        <Row icon={REPORT_GLYPH} title={PEOPLE_WORDS.report()} onPress={onReport} accessibilityHint={PEOPLE_WORDS.reportHint(name)} />
        {state.canBlock ? <Row icon={BLOCK_GLYPH} title={PEOPLE_WORDS.block()} tone="danger" onPress={() => onAskBlock(!state.confirming)} /> : null}
        {state.confirming ? (
          <View style={styles.confirm} accessibilityLiveRegion="polite">
            <Text variant="footnote" color="secondary">
              {PEOPLE_WORDS.blockHint(name)}
            </Text>
            <Text variant="footnote" color="secondary">
              {PEOPLE_WORDS.keptLine()}
            </Text>
            <View style={styles.acts}>
              <Button variant="danger" block={false} label={PEOPLE_WORDS.block()} onPress={onBlock} loading={state.busy === "block"} />
              <Button variant="ghost" block={false} label={PEOPLE_WORDS.cancel()} onPress={() => onAskBlock(false)} disabled={state.busy === "block"} />
            </View>
          </View>
        ) : null}
      </Group>
      {state.error === undefined ? null : <ErrorLine text={state.error} />}
    </DetailSheet>
  );
}

const styles = StyleSheet.create({
  confirm: { paddingHorizontal: 16, paddingBottom: 14, gap: 10 },
  acts: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
});
