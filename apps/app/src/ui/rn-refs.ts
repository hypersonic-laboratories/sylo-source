import type { ComponentRef } from "react";
import type { ScrollView, TextInput } from "react-native";

/** The ref types React Native 0.88 exports by name; 0.86 doesn't name them yet. */
export type ScrollViewInstance = ComponentRef<typeof ScrollView>;
export type TextInputInstance = ComponentRef<typeof TextInput>;
