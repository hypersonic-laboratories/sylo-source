/**
 * What Settings > Pod adds to the Your Sylo page's parts (./use-home.ts): the "On this Mac" group's facts (`home_settings`, the model's label)
 * and the way into a move to a computer. In the sample-data build, `?home=online&where=mac` is the Mac's own window
 * and `&where=pc` the PC's (the group shows, with made-up facts; `&model=none` has no local model), and `?move=mac`, `?move=pc` / `?move=other`
 * offer the Move in row for a Sylo in the cloud, in that computer's own window or on any other device (the build says "Coming soon" for
 * computers but in a PC's window, so the row is hidden elsewhere).
 */
import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { MOCK } from "@/api/config";
import { windowHome } from "@/core/desktop/home";
import { type HomeSettings, readHomeSettings } from "@/core/desktop/home-commands";
import type { ComputerSystem } from "@/core/desktop/home-facts";
import { thisComputer } from "@/core/home/copy";
import { usePinned } from "@/core/server/use-pinned";
import { moveFromSettings } from "@/features/onboarding/where/go";
import { holdsHere, thisSystem } from "@/features/onboarding/where/host";
import { DESKTOP } from "@/nav/desktop";
import { WHERE_MODE } from "@/state/onboarding";
import { connectionsOf } from "../model-connections";
import { useModel } from "../model-store";
import { openPlace, useSettingsShell } from "../shell/context";
import { type HereRow, hereRows, moveIn, type PodMode } from "./pod";

const home = windowHome(DESKTOP);

/** The made-up computer's `home_settings`, a Mac's or a PC's as each one's app sends it, read as a real answer is. */
const SAMPLE_ANSWERS: Readonly<Record<ComputerSystem, unknown>> = {
  mac: { ok: true, storedOn: { volume: "Macintosh HD", folder: "~/Application Support/Sylo" }, keepAwake: true, canKeepAwake: true },
  pc: { ok: true, storedOn: { volume: "C:", folder: "~\\AppData\\Local\\im.sylo.desktop\\home" }, keepAwake: true, canKeepAwake: true },
};

function sampleSettings(system: ComputerSystem): HomeSettings | undefined {
  const answer = readHomeSettings(SAMPLE_ANSWERS[system]);
  return answer.ok ? answer : undefined;
}

const SAMPLE_SETTINGS: Readonly<Record<ComputerSystem, HomeSettings | undefined>> = { mac: sampleSettings("mac"), pc: sampleSettings("pc") };

/**
 * The "On this Mac" (or "On this PC") group's rows, or none outside that computer's own window while it keeps the Sylo; and the awake switch's
 * change. `computer` is how the window names it, `system` which it is.
 */
export function useHere(
  mode: PodMode,
  computer: string,
  system: ComputerSystem | undefined,
): { readonly rows: readonly HereRow[]; readonly setAwake: (on: boolean) => void } {
  const params = useLocalSearchParams<{ model?: string }>();
  const held = useModel((s) => s.flow.held);
  const names = useModel((s) => s.names);
  const sampled = SAMPLE_SETTINGS[system ?? "mac"];
  const [settings, setSettings] = useState<HomeSettings | undefined>(MOCK && mode === "here" ? sampled : undefined);
  useEffect(() => {
    if (mode !== "here") {
      setSettings(undefined);
      return;
    }
    if (MOCK) {
      setSettings(sampled);
      return;
    }
    let gone = false;
    void home.settings().then((answer) => {
      if (!gone) setSettings(answer.ok ? answer : undefined);
    });
    return () => {
      gone = true;
    };
  }, [mode, sampled]);
  const setAwake = useCallback((on: boolean) => {
    setSettings((now) => (now === undefined ? now : { ...now, keepAwake: on }));
    if (MOCK) return;
    void home.setKeepAwake(on).then((answer) => {
      // the computer kept it as it was: the switch goes back
      if (!answer.ok) setSettings((now) => (now === undefined ? now : { ...now, keepAwake: !on }));
    });
  }, []);
  const local = connectionsOf(held, names).find((row) => row.id === "local");
  const model = MOCK ? (params.model === "none" ? undefined : "Qwen3 30B") : local?.model;
  const rows = mode === "here" ? hereRows({ settings, model, computer }) : [];
  return { rows, setAwake };
}

/**
 * The Move in row for a Sylo in the cloud: "here" in the window of a computer that can hold it (named `computer`: "this Mac", "this PC"),
 * "computer" elsewhere, or none; and what pressing it does.
 */
export function useMoveIn(
  mode: PodMode,
  where: Parameters<typeof moveIn>[0]["where"],
): { readonly kind: "here" | "computer" | undefined; readonly computer: string; readonly go: () => void } {
  const params = useLocalSearchParams<{ move?: string }>();
  const forced = MOCK && (params.move === "mac" || params.move === "pc" || params.move === "other") ? params.move : undefined;
  // a Sylo on a person's own server moves nowhere: a home is the cloud's (core/server/pinned.ts)
  const pinned = usePinned();
  const offered = forced !== undefined || (WHERE_MODE === "on" && !pinned);
  const mine = forced === undefined ? holdsHere : forced !== "other";
  const computer = thisComputer(forced === "mac" || forced === "pc" ? forced : thisSystem);
  const kind = moveIn({ mode, mine, offered, ...(where === undefined ? {} : { where }) });
  // the same path onboarding's "Where should your Sylo live?" takes: this computer straight to its setup, any other device to choosing which one.
  // Settings is drawn above the app on the web, so it goes first (openPlace) or the page would open dimmed behind it
  const shell = useSettingsShell();
  const go = useCallback(() => {
    const route = moveFromSettings({ on: mine ? "this" : null, setUpAt: null, joined: null, allowed: false, keptOn: false });
    if (route !== null) openPlace(shell, route);
  }, [mine, shell]);
  return { kind, computer, go };
}
