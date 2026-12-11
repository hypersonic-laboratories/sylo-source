/**
 * Where the Local model starts on the Model page when it is not set up (./model-local.ts localEntry): the computer whose Sylo lives on it ("On this computer", which
 * opens the sheet), any other window of such a Sylo (where to set it up, by that computer's name, with nothing to press), or a Sylo in the cloud (one line that local
 * models need the Sylo on a computer, with Move where a move exists).
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { haptic } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import type { LocalEntry } from "./model-local";
import { openLocal } from "./model-routes";
import { LocalLogo } from "./ProviderLogo";
import { Group, Row } from "./parts";

/** `onMove`: what Move does where the entry has it (it opens the move of the Sylo to a computer). */
export function LocalEntryGroup({ entry, editable, onMove }: { entry: LocalEntry; editable: boolean; onMove: () => void }) {
  useLanguageUpdates();
  const leading = <LocalLogo size={30} dim={entry.kind !== "here"} />;
  return (
    <View style={styles.local} testID="model-local-entry">
      <Group title={entry.group} {...(entry.kind === "cloud" ? {} : { note: entry.note })}>
        {entry.kind === "here" ? (
          <Row
            leading={leading}
            title={t`Local model`}
            line={entry.line}
            chevron
            onPress={() => {
              haptic("select");
              openLocal();
            }}
            disabled={!editable}
          />
        ) : entry.kind === "cloud" && entry.action !== undefined ? (
          <Row leading={leading} title={t`Local model`} line={entry.line} action={{ label: entry.action, onPress: onMove }} />
        ) : (
          <Row leading={leading} title={t`Local model`} line={entry.line} />
        )}
      </Group>
    </View>
  );
}

const styles = StyleSheet.create({
  local: { marginTop: 20 },
});
