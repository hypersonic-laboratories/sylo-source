/**
 * The list every plain Legend List of the app is (Tasks, Mepedia's tab, the notes sheet, the web's transcript): a LegendList that keeps its reading
 * place when everything is laid out again, by holding the place its keeper recorded (./usePlaceKeeper.ts). A screen uses `PlaceList` where it would use
 * `LegendList` and gets the same props and ref. Chat's transcript has its own scroll view and follower, and calls the hook on its own ref.
 * `list-place.guard.test.ts` holds every Legend List of the app to one or the other.
 */
import { LegendList, type LegendListProps, type LegendListRef } from "@legendapp/list/react-native";
import { type Ref, useCallback, useMemo, useRef } from "react";
import { Platform, useWindowDimensions } from "react-native";

import { domPadding } from "./domPadding";
import { useKeptScroll } from "./useKeptScroll";
import { type PlaceHandle, type PlaceKeeperOptions, usePlaceKeeper } from "./usePlaceKeeper";
import { useWebContentSize } from "./useWebContentSize";

export function PlaceList<T>({
  ref,
  onContentSizeChange,
  keepsEnd = true,
  keepId,
  ...props
}: LegendListProps<T> & {
  ref?: Ref<LegendListRef>;
  /** False for a list that opens at its top and is not read from its end: a list that fits its window is "at the end", and a hold would carry it to the end once rows arrive. */
  keepsEnd?: boolean;
  /** A route name for the list (lower case, dashes): its reading place is kept on the device across a restart (./useKeptScroll.ts). */
  keepId?: string;
}) {
  const inner = useRef<LegendListRef | null>(null);
  const keeperOptions = useRef<PlaceKeeperOptions>({});
  keeperOptions.current.ownsEnd = !keepsEnd;
  usePlaceKeeper(inner as unknown as { current: PlaceHandle | null }, undefined, keeperOptions);
  useKeptScroll(inner as never, keepId, props.data, props.keyExtractor as never);
  // one function for the life of the caller's ref: a new one each render would make the memoised LegendList render again with every render of this
  const setRef = useCallback(
    (list: LegendListRef | null) => {
      inner.current = list;
      if (typeof ref === "function") ref(list);
      else if (ref) (ref as { current: LegendListRef | null }).current = list;
    },
    [ref],
  );
  // the web's list draws a plain element and hands it every prop it does not know: there the size comes from the content itself (./useWebContentSize.ts)
  const web = Platform.OS === "web";
  useWebContentSize(inner, web ? onContentSizeChange : undefined);
  // and spreads its styles on that element too: their padding shorthands (React Native's, which a DOM element drops) are written as sides (./domPadding.ts)
  const dom = web ? { style: domPadding(props.style), contentContainerStyle: domPadding(props.contentContainerStyle) } : null;
  // A Legend List draws a row once and again only when its extra data changes, so a row that was sized to the window keeps the width it was first drawn at when the
  // window changes (a fold, an unfold, a turn, a split screen) and sits narrow beside a header and a composer that did follow it. The window's width is part of the
  // extra data of every list of the app, so rows are drawn again whenever it changes, and no screen has to remember to say so.
  const { width } = useWindowDimensions();
  const extraData = useMemo(() => ({ extra: props.extraData, width }), [props.extraData, width]);
  return <LegendList {...props} extraData={extraData} {...dom} {...(web ? null : { onContentSizeChange })} ref={setRef} />;
}
