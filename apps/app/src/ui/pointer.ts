import { Platform } from "react-native";

/** Hover is for a mouse or a trackpad, never a finger (hover gated to fine pointers). */
export const FINE_POINTER = Platform.OS === "web" && typeof matchMedia === "function" && matchMedia("(hover: hover) and (pointer: fine)").matches;
