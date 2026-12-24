/** Music (src/apps/music). */
import { useLocalSearchParams } from "expo-router";
import { LibraryScreen, useMusicCoversSeed, useMusicDevSeed } from "@/apps/music";

export default function MusicRoute() {
  useMusicDevSeed(useLocalSearchParams<{ seed?: string }>().seed);
  useMusicCoversSeed(useLocalSearchParams<{ seed?: string }>().seed);
  return <LibraryScreen />;
}
