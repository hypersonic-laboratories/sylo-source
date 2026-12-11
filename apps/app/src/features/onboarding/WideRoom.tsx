/**
 * WideRoom: the room over and under a step's column on a wide window (./wide `roomAbove`, `WIDE.roomBelow`), one on each side of it inside the scroll's
 * content. The column sits where WIDE.scroll centres it; in the Mac window it never rises under the title row (its lights, and the strip the window is
 * dragged by: ./WindowDrag), however short the window gets, and what doesn't fit scrolls. Nothing on a phone, or on the web at a phone's width.
 *
 *   <ScrollView contentContainerStyle={[styles.content, { paddingTop: insets.top }, wide && WIDE.scroll]}>
 *     <WideRoom above padded={insets.top} />   // the room the scroll's content keeps over the column already
 *     <View style={styles.column}>…</View>
 *     <WideRoom />
 *   </ScrollView>
 *
 * The two go in the box that takes the free height: a step whose column sits in a wrapper that grows on a wide window (the where pages'
 * contentWide) puts them inside that wrapper, or the wrapper would take a third of the room and the column would stop short of the centre.
 */
import { View } from "react-native";

import { TITLE_ROW_H, useMacLights } from "@/nav/title-row";

import { roomAbove, useWideStep, WIDE } from "./wide";

export function WideRoom({ above = false, padded = 0 }: { above?: boolean; padded?: number }) {
  const wide = useWideStep();
  const lights = useMacLights();
  if (!wide) return null;
  return <View style={above ? roomAbove(lights ? TITLE_ROW_H : 0, padded) : WIDE.roomBelow} />;
}
