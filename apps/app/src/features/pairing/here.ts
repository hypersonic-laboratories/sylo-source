// What this build offers of pairing (reach.ts), read once: the platform, the desktop app's window and the sample-data build don't change.
import { Platform } from "react-native";

import { MOCK } from "@/api/config";
import { DESKTOP } from "@/nav/desktop";

import { addsDevices, pairingOpening, scansCodes } from "./reach";

const FACTS = { platform: Platform.OS, isDesktop: DESKTOP, isSample: MOCK };

/** Devices in Settings, and its Add a device. */
export const ADDS_DEVICES: boolean = addsDevices(FACTS);
/** Scan a code on Add a device and on Use your other device. */
export const SCANS_CODES: boolean = scansCodes(FACTS);
/** How Use another device begins on this build (Add a device opens on its own first page first): the camera at once on a phone, this device's own code elsewhere. */
export const opening = (asked: boolean): "scan" | "show" | "ask" => pairingOpening(FACTS, asked);
/** The person's devices. */
export const DEVICES_ROUTE: string = "/settings/devices";
/** Add a device as a join notice's tap opens it: its first page says a device asked (backend API spec, rule 156). */
export const ASKED_ROUTE: string = "/settings/add-device?asked=1";
