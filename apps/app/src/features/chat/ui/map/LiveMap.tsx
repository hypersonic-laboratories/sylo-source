/**
 * The map inside a card in the thread is a live native view (MapLibre, a GL surface and its tile fetches), and the thread keeps every message mounted that
 * the list has not recycled. It is built only while its message is on screen, and for a moment after (a flick back keeps it), and a flat tile of the
 * map's colour stands in otherwise. The full-screen map is not this: it is always live.
 */
import type { ReactNode } from "react";
import { View } from "react-native";
import { useTheme } from "@/design";
import { useLingering, useOnScreen } from "../card-live";

const LINGER_MS = 2000;

export function LiveMap({ blockKey, width, height, children }: { blockKey: string; width: number; height: number; children: ReactNode }) {
  const { colors } = useTheme();
  const shown = useLingering(useOnScreen(blockKey), LINGER_MS);
  return shown ? <>{children}</> : <View style={{ width, height, backgroundColor: colors.bg.sunken }} />;
}
