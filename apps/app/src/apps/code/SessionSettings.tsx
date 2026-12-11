/**
 * A session's model, in the header's end beside Background tasks: one glass circle that opens one sheet with the Model list.
 * It is a choice the person makes now and then, so they are not a row of chips over the field all the time (the chat's composer has none). The new-session
 * screen keeps its chips (./NewThread.tsx): there they are what a session starts with.
 *
 *   ( ☰ )  ( ⏲ )          a dot on the circle: a model is picked and waits for the next message
 *
 * What the circle says and what the next words carry are one thing (./choices.ts `settingsFor`, asked here and by the store that sends). A session that takes no words
 * (the kept list, a computer that is idle, a finished one) has no circle.
 */

import { t } from "@lingui/core/macro";
import type { RefObject } from "react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { KeyboardController } from "react-native-keyboard-controller";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { GlassIconButton } from "@/ui";
import type { TextInputInstance } from "@/ui/rn-refs";
import { runningOf, settingsFor, usePicks } from "./choices";
import { refocusAfterSheet } from "./composerRules";
import { harnessOf } from "./harness";
import { canResume, type Session } from "./model";
import { sameModel, useModelChoices } from "./models";
import { PickSheet } from "./Pick";
import { applyChoice, nameOfModel, sectionsOfSettings } from "./settingsSheet";
import { isKeptView, useCode } from "./store";

const NO_SESSION: Session = { key: "", hostId: "", run: undefined, session: undefined, folder: "", title: "", state: "offline", at: 0, harness: "claude" };

/** What a session's settings are, from the host's lines and what the person picked: one derivation for the circle and for the composer's note. */
export function useSessionSettings(sessionKey: string, session: Session) {
  const source = useCode((s) => s.source);
  const lines = useCode((s) => s.threads[sessionKey]?.lines);
  // the model the computer says the session last answered with, for a session started there whose lines name none
  const hostModel = useCode((s) => s.threads[sessionKey]?.model);
  // the session is drawn from the kept list (./listKept.ts), not a computer's answer: it takes no words until the source's own list replaces it
  const kept = useCode((s) => isKeptView(s.snapshot));
  const pick = usePicks((s) => s.by[sessionKey]);
  const program = harnessOf(session.harness);
  const forks = source?.takesFork?.() === true;
  const settings = useMemo(() => settingsFor(session, lines ?? [], pick, hostModel, forks), [session, lines, pick, hostModel, forks]);
  const models = useModelChoices(program, session.hostId);
  // a pick the host now says the session is set to is applied: it is dropped, and the circle goes on saying what the host says
  useEffect(() => {
    if (settings.kind === "live")
      usePicks.getState().settle(sessionKey, runningOf(lines ?? [], program.parse), (picked, reported) => sameModel(models, picked, reported));
  }, [settings.kind, lines, sessionKey, program, models]);
  // a session that cannot take words (the kept list, its computer idle, finished) offers no choices for them either
  const closed = kept || session.state === "offline" || (session.state === "ended" && !canResume(session));
  return { settings, models, program, closed };
}

/** The model the session is on, or picked for its next words, in its exact name; undefined until the computer has said. */
export function useModelWords(sessionKey: string, session: Session | undefined): string | undefined {
  const { settings, models, program } = useSessionSettings(sessionKey, session ?? NO_SESSION);
  const id = settings.nextModel ?? settings.model;
  return session === undefined || id === undefined || id === "" ? undefined : nameOfModel(program, models, id);
}

/** Whether the session has a model choice to offer (the session's menu shows its row only then). */
export function useSettingsOffered(sessionKey: string, session: Session | undefined, hostName: string): boolean {
  const { settings, models, program, closed } = useSessionSettings(sessionKey, session ?? NO_SESSION);
  return session !== undefined && !closed && settings.kind !== "closed" && sectionsOfSettings(settings, program, models, hostName).length > 0;
}

/**
 * The sheet of a session's model. Opened from the session's menu (`shown`: the header holds no circle), or by its own circle where none is given.
 */
export const SessionSettingsButton = memo(function SessionSettingsButton({
  sessionKey,
  session,
  hostName,
  field,
  shown,
}: {
  sessionKey: string;
  session: Session;
  hostName: string;
  field: RefObject<TextInputInstance | null>;
  shown?: { readonly open: boolean; readonly onOpen: () => void; readonly onClose: () => void; readonly keyboardWasUp: RefObject<boolean> };
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { settings, models, program, closed } = useSessionSettings(sessionKey, session);
  const [own, setOwn] = useState(false);
  const open = shown ? shown.open : own;
  const setOpen = (value: boolean) => (shown ? (value ? shown.onOpen() : shown.onClose()) : setOwn(value));
  // the sheet is a window of its own and it takes the keyboard with it: the field is focused again only if the keyboard was up when the sheet opened
  const ownKeyboard = useRef(false);
  const keyboardWasUp = shown ? shown.keyboardWasUp : ownKeyboard;
  const refocus = useCallback(() => {
    const again = refocusAfterSheet({ web: Platform.OS === "web", keyboardWasUp: keyboardWasUp.current });
    keyboardWasUp.current = false;
    if (again) setTimeout(() => field.current?.focus(), 60);
  }, [field]);
  // another session on screen opens this one shut
  useEffect(() => setOwn(false), [sessionKey]);
  const sections = sectionsOfSettings(settings, program, models, hostName);
  if (closed || settings.kind === "closed" || sections.length === 0) return null;
  const pending = settings.nextModel !== undefined;
  const modelName =
    (settings.nextModel ?? settings.model) === undefined ? undefined : nameOfModel(program, models, (settings.nextModel ?? settings.model) as string);
  const standing = modelName ?? "";
  const choose = (id: string) => applyChoice(sessionKey, settings, models, id);
  return (
    <View>
      {shown ? null : (
        <GlassIconButton
          flat
          symbol="slider.horizontal.3"
          fallback="tune"
          label={pending ? t`Model, a change is picked for your next message` : t`Model`}
          hint={standing === "" ? t`Choose the model` : t`${standing}. Choose the model`}
          raised={Platform.OS !== "ios"}
          testID="code-settings"
          onPress={() => {
            keyboardWasUp.current = KeyboardController.isVisible();
            setOpen(true);
          }}
        />
      )}
      {pending && !shown ? <View pointerEvents="none" style={[styles.dot, { backgroundColor: colors.accent.solid, borderColor: colors.bg.canvas }]} /> : null}
      {open ? (
        <PickSheet
          title={t`Model`}
          sections={sections}
          onPick={choose}
          onClose={() => {
            setOpen(false);
            refocus();
          }}
        />
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create({
  dot: { position: "absolute", top: 1, end: 1, width: 11, height: 11, borderRadius: 6, borderWidth: 2 },
});
