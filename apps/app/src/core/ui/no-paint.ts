import { Platform } from "react-native";

/**
 * Spread on the root view of a surface that shows a secret on the web (`<View {...noPaint}>`): a Vault password, card number or one-time code, recovery words.
 * react-native-web writes it as `data-no-paint`, and the web's paint snapshot (src/boot/paint) keeps an empty box of that size in its place: nothing of it is
 * ever kept for the next visit. A phone has no snapshot, so it is nothing there.
 */
export const noPaint: object | null = Platform.OS === "web" ? { dataSet: { noPaint: "" } } : null;
