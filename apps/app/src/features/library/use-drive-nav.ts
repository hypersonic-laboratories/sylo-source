/**
 * The Drive's navigation state, shared by the phone and the wide web: the folder you are in, what is selected, and the sheet that is open. The folder is the route's own
 * `folder` param and each step down is a screen pushed on the Drive's stack, so the web's history, the iOS edge swipe and Android's Back all step up one folder;
 * on the wide web the selection follows into the URL a beat later, so a reload keeps it; the pieces that decide things are in ./drive-nav.ts.
 */
import { StackActions } from "@react-navigation/native";
import { type Href, router, useNavigation } from "expo-router";
import { useCallback, useEffect, useState } from "react";

import { type DriveParams, type DriveSheet, devSheet, idsOf, stepPlan, toggled } from "./drive-nav";
import { driveHref } from "./drive-route";
import type { DriveTree } from "./drive-tree";

/** Writing the selection into the URL redraws the shell, so it follows the state after this beat (Mepedia's lesson). */
export const URL_AFTER = 1000;

export type DriveNav = ReturnType<typeof useDriveNav>;

/**
 * `tree` is what the folders are now and `ready` says they have been read, so a folder named in the URL that is not there (deleted on another device) goes
 * back to the top only once they are. `urlSelect`: the selection follows into the URL (the wide web).
 */
export function useDriveNav(params: DriveParams, tree: DriveTree, ready: boolean, urlSelect: boolean) {
  const cwd = params.folder || null;
  const [selected, setSelected] = useState<string[]>(() => idsOf(__DEV__ || urlSelect ? params.select : undefined));
  const [selecting, setSelecting] = useState(() => __DEV__ && params.selecting === "1");
  const [sheet, setSheet] = useState<DriveSheet | null>(() => (__DEV__ ? devSheet(params) : null));
  const navigation = useNavigation();

  // a folder the URL names that is not there, once the folders are read: the top
  useEffect(() => {
    // this screen's own params: the focused route may by then be an item opened over it
    if (ready && cwd !== null && !tree.node(cwd)) (navigation as unknown as { setParams: (params: DriveParams) => void }).setParams({ folder: undefined });
  }, [ready, cwd, tree, navigation]);

  const go = useCallback(
    (id: string | null) => {
      if (id === cwd) return;
      const stack = navigation.getState()?.routes.map((r) => ((r.params as DriveParams | undefined)?.folder || null) as string | null) ?? [cwd];
      const plan = stepPlan(tree, stack, cwd, id);
      if (plan.how === "pop") navigation.dispatch(StackActions.pop(plan.count));
      else router[plan.how](driveHref(undefined, id === null ? {} : { folder: id }) as Href);
    },
    [cwd, tree, navigation],
  );

  const toggle = useCallback((id: string) => setSelected((s) => toggled(s, id)), []);
  const clear = useCallback(() => {
    setSelected([]);
    setSelecting(false);
  }, []);

  // the wide web's selection follows into the URL, only while the Library is the page you are on (an item opened in that beat keeps its own address)
  useEffect(() => {
    if (!urlSelect) return;
    const select = selected.join(",") || undefined;
    if ((params.select ?? undefined) === select) return;
    const t = setTimeout(() => {
      if (navigation.isFocused()) router.setParams({ select });
    }, URL_AFTER);
    return () => clearTimeout(t);
  }, [selected, urlSelect, params.select, navigation]);

  return { cwd, go, selected, setSelected, selecting, setSelecting, toggle, clear, sheet, setSheet };
}
