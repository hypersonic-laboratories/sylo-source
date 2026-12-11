/**
 * Whether IconSegments' chosen pill can be slid: on iOS, where a segmented control is dragged through its segments (iOS 26's Liquid Glass one
 * most of all) and people expect to. Android taps. The web's twin: ./segments-slide.web.ts.
 */
import { Platform } from "react-native";

export const SEGMENTS_SLIDE: boolean = Platform.OS === "ios";
