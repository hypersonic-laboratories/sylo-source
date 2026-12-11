/**
 * The composer's row of field and trailing circle (send, or stop), with the mic beside it, always: the two circles stand side by side at rest, with words,
 * with pictures staged and while your Sylo works, and nothing moves between them. The mic is hidden only where a take cannot be written down (a coding
 * session on a connection that does not do it): the circle then has the row alone. A tap on the mic starts a take, and the pill replaces the field and
 * the mic: it has its own ✕, level, stop and send. Stop has the take written down, and the words land in the field (`onWords`) to edit and send.
 * Everything a take needs to say shows as one line over the row.
 *
 *   <VoiceRow mode={mode} trailing={<Trailing />} onWords={addWords}>{field}</VoiceRow>
 */
import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration, space, useReducedMotion } from "@/design";
import type { Mode } from "@/features/chat/composer-rules";
import { slotLook } from "@/features/chat/slot-look";

import { HIT } from "./geometry";
import { useTranscribesVoice } from "./send";
import { isLive } from "./ui-state";
import { useVoiceTake } from "./use-voice-take";
import { VoiceMic } from "./VoiceMic";
import { VoiceNote } from "./VoiceNote";
import { VoiceRecorderBar } from "./VoiceRecorderBar";

/** What the composer's slot is doing: the same three the composer names (features/chat/composer-rules.ts). */
export type SlotMode = Mode;

// why: the mic's press box overlaps the send box's 5 pt empty inset by this much, so the two 34 pt circles stand 6 pt apart (not 10) and each still has 44 pt
const MIC_PULL = space[4];

export function VoiceRow({
  mode,
  trailing,
  onWords,
  dictation = false,
  lift = 0,
  children,
}: {
  mode: SlotMode;
  trailing: ReactNode;
  /** A stopped take, written down: the words for the composer's field, to edit and send. */
  onWords: (text: string) => void;
  /**
   * The words are all a take is for (a coding session's composer): the pill writes it down into the field and has no way to send it as a voice message, and
   * there is no microphone where your Sylo can't write a take down.
   */
  dictation?: boolean;
  /** How far the mic sits above the row's foot, to centre on the field's one-line box (../chat/composer-field.ts `buttonLift`). */
  lift?: number;
  children: ReactNode;
}) {
  const reduced = useReducedMotion();
  const take = useVoiceTake(() => {}, onWords, dictation);
  const phase = take.state.phase;
  const taking = isLive(phase);

  // drawn from the mode alone, as style props the CSS transitions ease: a React commit never lands on a value an animation wrote last (see ../chat/slot-look.ts)
  const writes = useTranscribesVoice();
  const micOff = dictation && !writes;
  const look = slotLook(mode, false, reduced, !micOff);
  const fade = reduced ? 0 : duration.quick;
  const slide = reduced ? 0 : duration.fast;
  const move = { transitionTimingFunction: cssEase.out } as const;

  return (
    <>
      <VoiceNote />
      <View style={styles.row}>
        <View
          style={[styles.field, taking ? styles.away : null]}
          pointerEvents={taking ? "none" : "auto"}
          aria-hidden={taking}
          accessibilityElementsHidden={taking}
          importantForAccessibility={taking ? "no-hide-descendants" : "auto"}
        >
          {children}
          <Animated.View style={[{ width: HIT * look.micAside, transitionProperty: "width", transitionDuration: slide }, move]} />
          {trailing}
        </View>
        {taking ? (
          <View style={styles.bar} pointerEvents="box-none">
            <VoiceRecorderBar take={take} dictation={dictation} />
          </View>
        ) : (
          <Animated.View
            style={[
              styles.mic,
              {
                bottom: lift,
                opacity: look.mic,
                transform: [{ translateX: -HIT * look.micAside + MIC_PULL * look.micAside }],
                transitionProperty: ["opacity", "transform"],
                transitionDuration: [fade, slide],
              },
              move,
            ]}
            pointerEvents={micOff ? "none" : "auto"}
            // not drawn where a take cannot be written down, so not read out and not in the Tab order either
            aria-hidden={micOff}
            accessibilityElementsHidden={micOff}
            importantForAccessibility={micOff ? "no-hide-descendants" : "auto"}
          >
            <VoiceMic take={take} focusable={!micOff} />
          </Animated.View>
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "flex-end" },
  field: { flex: 1, flexDirection: "row", alignItems: "flex-end" },
  away: { opacity: 0 },
  // the pill covers the field and the slot: its send circle is where the mic was
  bar: { position: "absolute", start: 0, end: 0, top: 0, bottom: 0, justifyContent: "center" },
  mic: { position: "absolute", end: 0, bottom: 0, width: HIT, height: HIT },
});
