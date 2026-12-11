/**
 * Open at login: the toggle Computer use and setup's last page share. Read from the Mac as the screen mounts; a screen shows it only once
 * the Mac said the app can open at login.
 */
import { useEffect } from "react";
import { View } from "react-native";

import { type Glyph, Group, ToggleRow } from "@/features/settings/parts";

import { LOGIN, loginToggle } from "./login";
import { Note, sayAnswer } from "./parts";
import { readLoginItem, setLoginItem, useHands } from "./store";

/** Reads, as the screen mounts, whether the app opens at login, and gives whether it can here. */
export function useLoginItem(): boolean {
  useEffect(() => {
    void readLoginItem();
  }, []);
  return useHands((s) => typeof s.login === "boolean");
}

/** The toggle; its answer is said at `note`. */
export function LoginToggle({ note, icon }: { note: string; icon?: Glyph }) {
  const login = useHands((s) => s.login);
  const draft = useHands((s) => s.loginDraft);
  const busy = useHands((s) => s.busy);
  const toggle = loginToggle(login, draft, busy);
  if (!toggle) return null;
  const change = async (enabled: boolean) => {
    const answer = await setLoginItem(enabled);
    sayAnswer(note, answer && (answer.ok ? { ok: true } : answer));
  };
  return (
    <ToggleRow
      {...(icon === undefined ? {} : { icon })}
      title={LOGIN.title}
      line={LOGIN.line}
      value={toggle.value}
      onChange={(enabled) => void change(enabled)}
      busy={toggle.busy}
      disabled={busy !== null && !toggle.busy}
    />
  );
}

const SETTINGS_NOTE = "settings-login";

/**
 * Open at login in general Settings, in every build of the desktop app (Computer use or not): the switch that can always turn it off in the app.
 * Drawn only once the app says it can open at login (Sylo.app on a Mac); nothing on a phone, in a browser tab, on Windows or Linux.
 */
export function OpenAtLoginGroup({ title }: { title?: string }) {
  const here = useLoginItem();
  if (!here) return null;
  return (
    <Group {...(title === undefined ? {} : { title })}>
      <View>
        <LoginToggle note={SETTINGS_NOTE} icon={{ ios: "arrow.right.circle", android: "login", web: "login" }} />
        <Note at={SETTINGS_NOTE} />
      </View>
    </Group>
  );
}
