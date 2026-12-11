// biome-ignore-all lint/style/noDefaultExport: the module react-native-reanimated is, with its default export
// biome-ignore-all lint/style/useNamingConvention: the names reanimated gives its exports
// The parts of the app's graph that need a phone, stood in so the transcript bundles for a browser: what the page needs of each is only that it is there.
import { Text, View } from "react-native";

const curve = () => () => 0;

// react-native-reanimated
export default { View, Text };
export const useSharedValue = (value: unknown) => ({ value, get: () => value, set: () => {}, addListener: () => {}, removeListener: () => {} });
export const useAnimatedStyle = () => ({});
export const withSpring = (value: unknown) => value;
export const withTiming = (value: unknown) => value;
export const withDelay = (_ms: number, value: unknown) => value;
export const cubicBezier = curve;
export const Easing = { bezier: curve, linear: () => 0 };
export const ReduceMotion = { Never: "never", System: "system", Always: "always" };
export const FadeIn = { duration: () => ({}) };
export const FadeOut = { duration: () => ({}) };
export const useReducedMotion = () => true;
