/** Music (src/apps/music). */
import { useLocalSearchParams } from "expo-router";
import { LibraryScreen, useMusicDevSeed } from "@/apps/music";

export default function MusicRoute() {
  useMusicDevSeed(useLocalSearchParams<{ seed?: string }>().seed);
  return <LibraryScreen />;
}
