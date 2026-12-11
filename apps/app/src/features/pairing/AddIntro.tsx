/**
 * Add a device's first page, on a phone and the desktop app: what adding does, then how each kind of device starts (a phone, a computer, a
 * browser, Chrome), each on a row with its mark, so the person knows what to do on the new device before this one scans, shows or types a code.
 * The buttons are this device's way in: Scan the code on a phone (Show a code instead under it), Show a code on a computer (Type the code under it).
 *
 *   Add a device
 *   Sign in on the new device, then scan the code it shows. …
 *   ON THE NEW DEVICE
 *   ┌ [📱] A phone or tablet ─────────────────────────┐
 *   │      Get Sylo from the App Store or Google Play… │
 *   │ [💻] A computer                                  │
 *   │ [🌐] A browser                                   │
 *   │ [🧩] Chrome on a computer ──────── (Mac: Set up) │
 *   └──────────────────────────────────────────────────┘
 *   [ Scan the code ]
 *     Show a code instead
 */
import { Platform } from "react-native";

import { MarkPlate } from "@/features/settings/DeviceMark";
import type { Mark } from "@/features/settings/device-items";
import { Group, PLATE_INSET, Row } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button } from "@/ui";

import { ADD_INTRO, type AddWay, type AddWayKind } from "./add-ways";
import { PairActions, PairShell } from "./PairShell";
import { PAIR } from "./pair-words";

const MARKS: Readonly<Record<AddWayKind, Mark>> = {
  phone: Platform.OS === "android" ? "android" : "iphone",
  computer: "computer",
  web: "browser",
  extension: "extension",
};

export interface AddIntroProps {
  readonly ways: readonly AddWay[];
  /** Where this device has a camera: Scan the code leads, and Show a code is the other way. */
  readonly onScan?: (() => void) | undefined;
  readonly onShow: () => void;
  readonly onType: () => void;
  /** The desktop app with the extension in its build: Chrome's row opens its own steps. */
  readonly onChrome?: (() => void) | undefined;
  readonly onLeave: () => void;
}

export function AddIntro({ ways, onScan, onShow, onType, onChrome, onLeave }: AddIntroProps) {
  useLanguageUpdates();
  const scans = onScan !== undefined;
  return (
    <PairShell
      title={PAIR.title.add}
      line={ADD_INTRO.line(scans)}
      onBack={onLeave}
      footer={
        <PairActions>
          {onScan ? (
            <>
              <Button label={ADD_INTRO.scan} onPress={onScan} accessibilityHint={PAIR.scanLine} testID="add-scan" />
              <Button label={ADD_INTRO.showInstead} variant="ghost" onPress={onShow} testID="add-show" />
            </>
          ) : (
            <>
              <Button label={ADD_INTRO.show} onPress={onShow} testID="add-show" />
              <Button label={ADD_INTRO.type} variant="ghost" onPress={onType} testID="add-type" />
            </>
          )}
        </PairActions>
      }
    >
      <Group title={ADD_INTRO.ways} inset={PLATE_INSET} flush>
        {ways.map((way) => (
          <Row
            key={way.kind}
            leading={<MarkPlate kind={MARKS[way.kind]} />}
            title={way.title}
            line={way.line}
            {...(way.kind === "extension" && onChrome ? { action: { label: ADD_INTRO.setUpChrome, name: way.title, onPress: onChrome } } : {})}
          />
        ))}
      </Group>
    </PairShell>
  );
}
