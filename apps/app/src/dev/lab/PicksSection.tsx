/**
 * Lab · stays with pictures (/lab?section=genui&only=picks&photos=<base url>&chosen=<n>): the Stays list as a place that has pictures draws
 * it. A block carries none (rule 938), so the sample block's rows are given theirs here, `<base>/<n>.jpg` for the nth, the way a source
 * that vouches for them would. `chosen` is the row picked (the rest step back); without it every row is open. Dev only.
 */
import { useLocalSearchParams } from "expo-router";
import { View } from "react-native";
import { readBlock, tapFor } from "@/features/chat/ui/blocks";
import { type Picks, picksOf } from "@/features/chat/ui/picks";
import { SAMPLE_BLOCKS } from "@/features/chat/ui/samples";
import type { Choice, ChoiceState } from "@/features/chat/ui/UiChoices";
import { UiPicks } from "@/features/chat/ui/UiPicks";

function samplePicks(photos: string | undefined): Picks {
  const reading = readBlock(SAMPLE_BLOCKS.stays, false);
  const node = reading.kind === "ui" ? reading.root.children[0] : undefined;
  if (node?.type !== "Stays") throw new Error("the stays sample did not read");
  const picks = picksOf(node, 0);
  if (picks.kind !== "stays") throw new Error("not stays");
  // the first three rows have a picture and the last does not: a source rarely has one for every place
  const rows = picks.rows.map((row, i) => (photos && i < 3 ? { ...row, photo: `${photos}/${i}.jpg` } : row));
  return { ...picks, rows };
}

export function PicksSection() {
  const { photos, chosen } = useLocalSearchParams<{ photos?: string; chosen?: string }>();
  const picks = samplePicks(photos);
  const choices: Choice[] = picks.items.map((item, i) => ({ key: picks.rows[i]?.key ?? String(i), title: item.title, tap: tapFor(item.action) }));
  const stateOf = (c: Choice): ChoiceState => (chosen === undefined ? "open" : c.key === `0:${chosen}` ? "chosen" : "passed");
  return (
    <View>
      <UiPicks picks={picks} choices={choices} stateOf={stateOf} onTap={() => {}} />
    </View>
  );
}
