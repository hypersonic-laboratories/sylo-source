/**
 * Where the Morning plan thinks the person is, on its page: one quiet line ("Weather for Oakland, California, United States") with how it knows, and a way to
 * correct it. The person's own words win over the network's guess, and "Use my connection" gives the guess back. Shown for the routine that uses a place
 * and for no other.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useEffect, useState } from "react";
import { Keyboard, StyleSheet, View } from "react-native";
import { TextAction } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/updates";
import { DeclineButton, Field, SheetCard, Text } from "@/ui";
import { type PlaceSource, usePlaceSource } from "./place";
import { isPlaceText, typedPlace } from "./place-text";

/** How long a saved place may take to come back in the listing before the line stops saying it is saving. */
const SAVING_MS = 8000;

export function PlaceLine({ routine }: { routine: string }) {
  const source = usePlaceSource(routine);
  return source.place === undefined ? null : <PlaceCard source={source} place={source.place} />;
}

const weatherFor = (place: string): string => t`Weather for ${place}`;

function PlaceCard({ source, place }: { source: PlaceSource; place: NonNullable<PlaceSource["place"]> }) {
  useLanguageUpdates();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(place.text);
  // what was just sent: the line says so until the listing shows it (or the wait runs out)
  const [sent, setSent] = useState<{ readonly text: string | undefined } | undefined>(undefined);
  const saving = sent !== undefined;
  const typed = typedPlace(text);
  const fits = typed === undefined || isPlaceText(typed);

  useEffect(() => {
    if (sent === undefined) return;
    if (sent.text === undefined ? place.by === "network" : place.by === "you" && place.text === sent.text) {
      setSent(undefined);
      return;
    }
    const timer = setTimeout(() => setSent(undefined), SAVING_MS);
    return () => clearTimeout(timer);
  }, [sent, place.text, place.by]);

  const send = (to: string | undefined) => {
    // the field is going: put the keyboard down with it, so the focus does not fall on the page's words box (Android gives it to the first field it finds)
    Keyboard.dismiss();
    setSent({ text: to });
    source.tell(to);
    setEditing(false);
  };

  if (editing) {
    return (
      <SheetCard>
        <Text variant="footnote" color="tertiary">
          <Trans>Where you are</Trans>
        </Text>
        <Field
          value={text}
          onChangeText={setText}
          placeholder={t`City, region, country`}
          maxLength={80}
          autoFocus
          accessibilityLabel={t`Where you are`}
          returnKeyType="done"
          onSubmitEditing={() => typed !== undefined && fits && send(typed)}
        />
        <Text variant="footnote" color="tertiary">
          <Trans>Your Sylo looks up the weather for this place.</Trans>
        </Text>
        <View style={styles.row}>
          <TextAction
            label={t`Save`}
            onPress={() => typed !== undefined && send(typed)}
            disabled={typed === undefined || !fits}
            hint={t`Uses this place for the weather`}
          />
          {place.by === "you" ? (
            <TextAction label={t`Use my connection`} onPress={() => send(undefined)} hint={t`Goes back to the place your connection suggests`} />
          ) : null}
          <DeclineButton label={t`Cancel`} onPress={() => setEditing(false)} />
        </View>
      </SheetCard>
    );
  }
  return (
    <View style={styles.line}>
      <Text variant="subheadline" wholeWords accessibilityLiveRegion="polite" aria-live="polite">
        {weatherFor(place.text)}
      </Text>
      <View style={styles.how}>
        <Text variant="footnote" color="tertiary" style={styles.words}>
          {saving ? t`Saving…` : place.by === "you" ? t`As you told your Sylo.` : t`A guess from your connection.`}
        </Text>
        <TextAction
          label={t`Change`}
          name={t`Change where you are`}
          onPress={() => {
            setText(place.text);
            setEditing(true);
          }}
          disabled={saving}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  // the place has the whole width (it is long: "Nuremberg, Bavaria, Germany"); how it is known and the way to change it share the line under it
  line: { gap: 2 },
  how: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  words: { flex: 1 },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
});
