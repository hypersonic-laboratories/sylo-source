import type { TextInputProps } from "react-native";

/**
 * The props of a field that takes a secret the person pastes, such as an API key, and is not a login: it stays masked, and no autofill or password
 * manager is to offer to fill it, save it or suggest one. Spread it on a Field with the platform.
 *
 *   <Field {...secretField(Platform.OS)} value={key} onChangeText={setKey} />
 *
 * - Android: `importantForAutofill="no"` keeps the system's autofill out and `autoComplete="off"` says it is no username or password.
 *   A password manager that reads the screen (RoboForm) takes any masked field for a login; these are what a field can say to it.
 *   Where the system offers autofill on views the app called unimportant (Android 16 on the Xiaomi test phone), neither is read, and a masked field
 *   still opens a session and the manager's "Log In" popup. The one thing that view-type filter does honour is the return key: a field whose action
 *   is Send or Search is skipped (the platform's default list is IME actions 3 and 4), so the key's action is Send, which stays the keyboard's own
 *   check. It overrides a `returnKeyType` set before the spread; iOS and the web keep theirs.
 * - iOS: `textContentType="none"` keeps the keychain's suggestion bar off.
 * - The web: `autocomplete="off"` and the opt-outs 1Password, LastPass, Bitwarden and the form-type convention read, drawn as data attributes.
 * - No capitals, correction or spell check: a key is pasted as it is.
 */
export function secretField(os: string): Omit<TextInputProps, "style"> {
  return {
    secureTextEntry: true,
    autoCapitalize: "none",
    autoCorrect: false,
    spellCheck: false,
    autoComplete: "off",
    textContentType: "none",
    importantForAutofill: "no",
    ...(os === "android" ? { returnKeyType: "send" as const } : null),
    ...(os === "web" ? ({ dataSet: { "1pIgnore": "true", lpignore: "true", bwignore: "true", formType: "other" } } as object) : null),
  };
}
