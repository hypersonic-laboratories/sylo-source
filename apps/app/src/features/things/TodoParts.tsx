/**
 * A to-do's page, past its title: what it is, and its one button. ThingPage lays them out; the words are the app's (./starter-words.ts) and
 * the acts the source's (./shape.ts). What it is reads smaller than the title but in the page's own near-black ink (readable; the list's line is the dim one), and
 * its button runs the page's full width, larger than a button elsewhere, so the one thing to do on the page is the one big thing on it.
 */
import { StyleSheet, View } from "react-native";

import { unbroken } from "@/features/chat/cards/parts";
import { ConnectWatch } from "@/features/onboarding/connect/use-connectors";
import { Button, Text } from "@/ui";

import { TASK_DESCRIPTION } from "./look";
import { usePressFrom } from "./press-from";
import type { TodoActs } from "./shape";
import { buttonOwner } from "./starter-press";
import { opensConnect } from "./starter-targets";
import type { Thing } from "./types";

/** What it is, first person, as the page's quiet body text. */
export function TodoDescription({ thing }: { thing: Thing }) {
  const words = thing.todo?.description;
  if (!words) return null;
  return (
    <Text variant="subheadline" color="primary" style={[TASK_DESCRIPTION, styles.description]} lineBreakStrategyIOS="push-out">
      {unbroken(words, true)}
    </Text>
  );
}

/** The one button of a to-do, the page's full width and its larger size. None once it is done. */
export function TodoButton({ thing, todo }: { thing: Thing; todo: TodoActs }) {
  const here = usePressFrom();
  const owner = buttonOwner(thing);
  const cta = owner?.todo?.cta;
  if (!owner || !cta || thing.state === "done") return null;
  return (
    <View style={styles.button}>
      {opensConnect(thing) ? <ConnectWatch /> : null}
      <Button label={cta.label} size="hero" block haptic="select" onPress={() => todo.press(thing, here)} />
    </View>
  );
}

const styles = StyleSheet.create({
  description: { marginTop: 12 },
  button: { marginTop: 24 },
});
