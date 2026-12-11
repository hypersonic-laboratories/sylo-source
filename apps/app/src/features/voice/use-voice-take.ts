/**
 * The voice take the composer holds: a controller over the platform's recorder, whose state the mic, the pill and the note draw, and whose
 * finished take goes to your Sylo (./send.ts), or, with `dictation`, is only ever written down for the composer's field. One take at a time; letting go of
 * the composer lets go of the microphone.
 */
import { t } from "@lingui/core/macro";
import { useEffect, useRef, useState } from "react";
import { AppState, Platform } from "react-native";

import { markFrame } from "@/core/perf/marks";
import { haptic } from "@/design";

import { type HandedTake, VoiceController, type VoiceState } from "./controller";
import { playback } from "./live";
import { openRecording, warmRecorder } from "./recorder";
import { say } from "./say";
import { sendTake, takeWriter } from "./send";
import { useVoiceUi } from "./ui-state";

export type VoiceTake = {
  readonly state: VoiceState;
  readonly controller: VoiceController;
};

const INITIAL: VoiceState = { phase: "idle" };

export function useVoiceTake(onSent: (take: HandedTake) => void, onWords: (text: string) => void, dictation = false): VoiceTake {
  const [state, setState] = useState<VoiceState>(INITIAL);
  const sent = useRef(onSent);
  sent.current = onSent;
  const words = useRef(onWords);
  words.current = onWords;
  // read when a take is handed over, not when the controller is made: a composer that changes kind keeps the take it has
  const dictating = useRef(dictation);
  dictating.current = dictation;
  // set when the words land, read by the effect below on the frame the pill goes: a take written down is not a take discarded
  const written = useRef(false);
  const [controller] = useState(
    () =>
      new VoiceController(
        openRecording,
        (take) => {
          // a composer that is not Chat's (a coding session) only ever writes a take down into its field: a take is never handed to your Sylo as a voice message
          if (!dictating.current) sendTake(take);
          sent.current(take);
        },
        (next) => {
          setState(next);
          useVoiceUi.setState({ phase: next.phase, failure: next.failure, unwritten: next.unwritten });
        },
        takeWriter,
        (text) => {
          written.current = true;
          words.current(text);
        },
      ),
  );

  // feel and say what happened, once each, on the frame it happens
  const was = useRef<VoiceState["phase"]>("idle");
  useEffect(() => {
    const before = was.current;
    was.current = state.phase;
    if (before === state.phase) return;
    // the pill is up once the microphone is being asked for; "ready" is the microphone open (core/perf/marks)
    if (state.phase === "requesting") {
      playback.pauseAll();
      markFrame("voice", "paint");
    }
    if (state.phase === "recording") markFrame("voice", "ready");
    if (state.phase === "recording" && before === "requesting") {
      haptic("commit");
      say(t`Recording`);
      // the microphone opened after the app had already gone: what it hears is kept, not recorded into the dark
      if (Platform.OS !== "web" && AppState.currentState === "background") controller.interrupt();
    }
    if (state.phase === "writing") {
      haptic("commit");
      say(t`Recording stopped. Writing down what you said.`);
    }
    if (state.phase === "stopped" && before === "recording") {
      haptic("commit");
      say(t`Recording stopped. Send it, or discard it.`);
    }
    if (state.phase === "stopped" && before === "writing") {
      haptic("error");
      say(t`Couldn’t write that down. Your recording is kept.`);
    }
    if (state.phase === "sending") haptic("commit");
    if (state.phase === "error") haptic("error");
    if (state.phase === "idle" && before === "sending") say(t`Voice message sent`);
    else if (state.phase === "idle" && before === "writing" && written.current) {
      written.current = false;
      haptic("commit");
      say(t`Your words are in the message box. Edit them, or send.`);
    } else if (state.phase === "idle" && (before === "requesting" || before === "recording" || before === "writing" || before === "stopped")) {
      haptic("select");
      say(t`Recording discarded`);
    }
  }, [state.phase, controller]);

  useEffect(() => {
    controller.revive();
    // the composer is open: the microphone is made ready for a tap (where that is free)
    warmRecorder(false);
    useVoiceUi.setState({
      dismiss: () => controller.dismiss(),
      writeAgain: () => controller.writeAgain(),
      dismissUnwritten: () => controller.dismissUnwritten(),
    });
    return () => {
      controller.dispose();
      useVoiceUi.setState({ phase: "idle", failure: undefined, unwritten: undefined, dismiss: () => {}, writeAgain: () => {}, dismissUnwritten: () => {} });
    };
  }, [controller]);

  // a phone's app that goes to the background does not keep the microphone: what was said is kept to come back to. A page keeps recording, as a tab does.
  useEffect(() => {
    if (Platform.OS === "web") return;
    const subscription = AppState.addEventListener("change", (next) => {
      if (next === "background") controller.interrupt();
    });
    return () => subscription.remove();
  }, [controller]);
  return { state, controller };
}
