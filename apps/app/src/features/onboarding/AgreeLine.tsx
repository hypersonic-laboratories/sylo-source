/**
 * The agreement, as one small line under the Continue of the step that takes the address or number: "By continuing, you agree to the Terms
 * and Privacy Policy." Continuing is the agreement, so there is no box and no screen of its own; the two documents are real links (the
 * in-app browser sheet on a phone, a new tab on the web) and pressing one never continues. The agreement is recorded on the device when the
 * code is verified (state/onboarding.ts `recordConsent`).
 */
import { t } from "@lingui/core/macro";
import { Platform, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { openSite, SITE } from "@/features/settings/links";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

/** The two words of "Privacy Policy" are held together by a no-break space, so a narrow phone breaks the line before them and never between them. */
export const AGREE = {
  get lead() {
    return t`By continuing, you agree to the `;
  },
  get terms() {
    return t`Terms`;
  },
  get between() {
    return t` and `;
  },
  get privacy() {
    return t`Privacy\u00a0Policy`;
  },
  get tail() {
    return t`.`;
  },
};

export function AgreeLine() {
  // reads the language, so the line draws again when it changes
  useLanguageUpdates();
  return (
    <View style={styles.line}>
      <Text variant="footnote" color="tertiary" align="center">
        {AGREE.lead}
        <DocWord label={AGREE.terms} url={SITE.terms} />
        {AGREE.between}
        <DocWord label={AGREE.privacy} url={SITE.privacy} />
        {AGREE.tail}
      </Text>
    </View>
  );
}

/**
 * A document's name inside the line: a link that opens the page and never continues. On the web it is a real anchor (a new tab, which
 * the browser opens once: an onPress as well would open it twice); on a phone a press opens the in-app browser sheet.
 */
function DocWord({ label, url }: { label: string; url: string }) {
  const { colors } = useTheme();
  const open = Platform.OS === "web" ? { href: url, hrefAttrs: { target: "_blank", rel: "noopener noreferrer" } } : { onPress: () => openSite(url) };
  return (
    <Text
      variant="footnote"
      accessibilityRole="link"
      suppressHighlighting
      style={{ color: colors.text.link, textDecorationLine: "underline", fontWeight: "600" }}
      {...(open as object)}
    >
      {label}
    </Text>
  );
}

const styles = StyleSheet.create({
  line: { marginTop: 12 },
});
