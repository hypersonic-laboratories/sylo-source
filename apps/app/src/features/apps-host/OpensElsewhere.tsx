/** What a host shows in place of an app its engine will not run (./surface.ts): one plain line. */
import { StyleSheet, View } from "react-native";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui/Text";
import type { AppHostProps } from "./AppHost.types";

import { opensOnIphone } from "./surface";

/** `line` is what it says: where the app opens (the default), or, for an engine that refused the view, that it cannot open here. */
export function OpensElsewhere({ style, line = opensOnIphone() }: Pick<AppHostProps, "style"> & { line?: string }) {
  useLanguageUpdates();
  return (
    <View style={[styles.host, style]} testID="apps-host-opens-elsewhere">
      <Text variant="body" color="secondary" align="center">
        {line}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({ host: { overflow: "hidden", alignItems: "center", justifyContent: "center", padding: 24 } });
