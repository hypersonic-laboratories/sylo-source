import { Platform, type ViewStyle } from "react-native";
import { FINE_POINTER } from "@/ui/pointer";
import { bubbleCapFor } from "./bubble-style";

/**
 * The holder of every card on the thread (a task, an app, a document, a map, a heads-up, a brief, a request, a strip of options): the width a long reply's bubble
 * reaches, so the cards and the words stand in one column of one width, and it shrinks with the pane as the bubble does. Cards are not capped by a number of their own.
 */
export const cardHold = { alignSelf: "stretch", ...bubbleCapFor("them", Platform.OS === "web" && FINE_POINTER) } as const satisfies ViewStyle;
