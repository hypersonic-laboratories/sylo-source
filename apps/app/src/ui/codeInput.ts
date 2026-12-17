/** Digits, or the letters of a server of the person's own. */
export type CodeKind = "digits" | "letters";

/**
 * The keyboard and autofill of a code field. Digits: the number pad, and the code the phone read from a text or an email offered to fill in.
 * Letters: capitals, and nothing offered to fill in, as what the phone would offer is a code of digits from Sylo's own service.
 */
export function codeInputProps(kind: CodeKind, os: string) {
  if (kind === "letters") {
    return {
      keyboardType: "default",
      inputMode: "text",
      autoCapitalize: "characters",
      textContentType: "none",
      autoComplete: "off",
      importantForAutofill: "no",
    } as const;
  }
  return {
    keyboardType: "number-pad",
    inputMode: "numeric",
    textContentType: "oneTimeCode",
    autoComplete: os === "android" ? "sms-otp" : "one-time-code",
    importantForAutofill: "yes",
  } as const;
}
