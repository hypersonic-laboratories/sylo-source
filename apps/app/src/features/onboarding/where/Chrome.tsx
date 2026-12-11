/**
 * Sylo in your Chrome, the desktop setup's optional page between the permissions and Keep it on: whether Chrome is here, add the extension,
 * its code, then Connected. Skippable at every stage ("You can add it later in Settings"). The steps are features/chrome's; this is the page.
 */

import { Redirect } from "expo-router";
import { StyleSheet, View } from "react-native";
import { ChromeBody, chromeHeading } from "@/features/chrome/ChromeBody";
import { CHROME_HERE } from "@/features/chrome/here";
import { useChromeLink } from "@/features/chrome/use-chrome";
import { CHROME } from "@/features/chrome/words";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, Text } from "@/ui";

import { back, goPastChrome } from "./go";
import { WherePage } from "./parts";
import { ALLOW } from "./words";

export function ChromeStep() {
  useLanguageUpdates();
  const name = useAgentName();
  const link = useChromeLink();
  // connected, or linked with Chrome closed: nothing more to do here
  const done = link.stage === "connected" || link.stage === "away";
  // a build or a window with nothing to add: straight on to Keep it on
  if (!CHROME_HERE) return <Redirect href="/where/keep-on" />;
  const { title, lede } = chromeHeading(link.stage, name, link.found, link.asks);
  return (
    <WherePage
      eyebrow={ALLOW.eyebrow}
      title={title}
      {...(lede ? { lede } : {})}
      onBack={() => back("/where/allow")}
      footer={
        done ? (
          <Button label={CHROME.next} onPress={goPastChrome} />
        ) : (
          <>
            <Button label={CHROME.skip} variant="secondary" onPress={goPastChrome} />
            <Text variant="footnote" color="tertiary" style={styles.center}>
              {CHROME.later}
            </Text>
          </>
        )
      }
    >
      <View>
        <ChromeBody link={link} align="center" />
      </View>
    </WherePage>
  );
}

const styles = StyleSheet.create({ center: { textAlign: "center" } });
