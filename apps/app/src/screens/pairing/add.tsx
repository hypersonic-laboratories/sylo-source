/**
 * Add a device, on a device signed in (features/pairing): from Settings, Devices. Its first page says what adding does and how each kind of
 * device starts (AddIntro); then a phone opens the app's own scanner (Show a code instead under it), and the desktop app shows its own code
 * (Type the code under it). A code the extension or a link handed over skips the first page and is read at once. A Sylo code the scanner reads
 * is handed over as a link's would be, and the screen takes it. Done, or ended and left, it goes back to where it was opened from. Opened from a join notice's tap
 * (`?asked=1`), its first page says a device asked to join, and offers to scan or type its code, or Not mine.
 *
 * Sample-data build, dev only: the same screen in each state (?state=, features/pairing/samples.ts), and the scanner's page in its own
 * (?state=scan|scan-stray|scan-denied|scan-asking), with a stand-in for the camera's picture.
 */
import { type Href, router, useLocalSearchParams } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { MOCK } from "@/api/config";
import { buildSettings } from "@/core/config/build-settings";
import { downloadPageFor } from "@/core/config/endpoints";
import { hasHandedCode } from "@/core/pairing/handoff";
import { useApprovePairing } from "@/core/pairing/use-pairing";
import { usePinned } from "@/core/server/use-pinned";
import { CHROME_DIALOG, CHROME_HERE } from "@/features/chrome/here";
import { AddPairingScreen } from "@/features/pairing/AddPairingScreen";
import { addWays, webAppHost } from "@/features/pairing/add-ways";
import { DEVICES_ROUTE, SCANS_CODES } from "@/features/pairing/here";
import { cameraStays } from "@/features/pairing/reach";
import { ScanCode } from "@/features/pairing/ScanCode";
import { sampleAdd, sampleScan } from "@/features/pairing/samples";
import { PictureStandIn, ScanPage } from "@/features/pairing/scan-parts";
import { RELEASE } from "@/release";
import { useSession } from "@/session/session";
import { PageInsets } from "@/ui/page-insets";

function openDevices() {
  router.replace(DEVICES_ROUTE as Href);
}

function leave() {
  if (router.canGoBack()) router.back();
  else router.replace(DEVICES_ROUTE as Href);
}

const openChrome = CHROME_HERE ? () => router.push(CHROME_DIALOG) : undefined;

/** The first page's ways, with this build's own addresses: its download page and Sylo on the web's host. */
function useIntro(environment: string | undefined, downloadPage: string | undefined) {
  // the ways are made again when the pin is chosen, changed or left
  const pinned = usePinned();
  return useMemo(
    () => ({ ways: addWays({ downloadPage, webApp: webAppHost(environment), chrome: RELEASE.chromeExtension, pinned }), onChrome: openChrome }),
    [environment, downloadPage, pinned],
  );
}

function LiveAddPairing() {
  const asked = useLocalSearchParams<{ asked?: string }>().asked === "1";
  const pairing = useSession((s) => s.pairing);
  const endpoints = useSession((s) => s.endpoints);
  const intro = useIntro(endpoints?.env, endpoints?.downloadPage);
  // the first page waits for the person's choice: nothing is shown or scanned until they press
  const state = useApprovePairing(pairing);
  // a code the extension or a link handed over is read at once (the pairing starts it): no first page in front of it
  const [isHanded] = useState(() => hasHandedCode());
  // a code the extension handed over that is no longer there to answer opens nothing to read: the page it opened goes
  useEffect(() => {
    if (state.gone) leave();
  }, [state.gone]);
  const [isScanning, setScanning] = useState(false);
  if (isScanning && state.isAvailable && cameraStays(state.step)) {
    const close = () => setScanning(false);
    return (
      <ScanCode
        onScanned={() => {
          close();
          state.takeHanded();
        }}
        onType={() => {
          close();
          state.type();
        }}
        {...(asked
          ? {}
          : {
              onShow: () => {
                close();
                state.show();
              },
            })}
        // back to the first page, or to the join notice's page
        onBack={close}
      />
    );
  }
  return (
    <AddPairingScreen
      state={state}
      onLeave={leave}
      onDevices={openDevices}
      asked={asked}
      {...(isHanded ? {} : { intro })}
      {...(SCANS_CODES ? { onScan: () => setScanning(true) } : {})}
    />
  );
}

function SampleAddPairing() {
  const params = useLocalSearchParams<{ state?: string; asked?: string; camera?: string }>();
  const sample = __DEV__ ? params.state : undefined;
  const asked = params.asked === "1";
  // `?camera=0`: this device has none, as the desktop app on a Mac (Show a code and Type the code, not Scan)
  const hasCamera = SCANS_CODES && (__DEV__ ? params.camera !== "0" : true);
  const intro = useIntro(buildSettings().env, downloadPageFor(buildSettings()));
  const scan = sampleScan(sample);
  if (scan) {
    const back = () => router.setParams({ state: "idle" });
    return (
      <ScanPage
        status={scan.status}
        isStray={scan.isStray}
        picture={<PictureStandIn />}
        onSettings={back}
        onType={() => router.setParams({ state: "typing" })}
        {...(asked ? {} : { onShow: () => router.setParams({ state: "showing" }) })}
        onBack={back}
      />
    );
  }
  // the first page's buttons walk the stand-ins as the live ones walk the pairing
  const state = {
    ...sampleAdd(sample),
    show: () => router.setParams({ state: "showing" }),
    type: () => router.setParams({ state: "typing" }),
    stop: () => router.setParams({ state: "idle" }),
  };
  return (
    <AddPairingScreen
      state={state}
      onLeave={leave}
      onDevices={openDevices}
      asked={asked}
      intro={intro}
      {...(hasCamera ? { onScan: () => router.setParams({ state: "scan" }) } : {})}
    />
  );
}

const Page = MOCK ? SampleAddPairing : LiveAddPairing;

/**
 * The page measures its own safe area: on a phone it is often opened over Settings (Devices → Add), so it lies inside Settings' sheet, which
 * already sits below the status bar; read from the window, its top inset was the status bar's again, a band of nothing above the title.
 */
export default function AddPairing() {
  return (
    <SafeAreaProvider>
      <PageInsets>
        <Page />
      </PageInsets>
    </SafeAreaProvider>
  );
}
