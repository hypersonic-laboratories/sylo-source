/**
 * The size the backdrop (the sky or a picture) and every fade's copy of it are drawn for: the window's. A phone's window keeps its size when the keyboard
 * comes up (the keyboard lies over the app); the web's is told apart from what the keyboard leaves (./backdrop-size.web.ts).
 */
import { useWindowDimensions } from "react-native";

export function useBackdropSize(): { width: number; height: number } {
  const { width, height } = useWindowDimensions();
  return { width, height };
}
