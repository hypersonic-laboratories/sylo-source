/**
 * The camera's permission for a scanner on a phone, asked as ./camera-ask.ts says: once on opening, also past a refusal the system still asks past.
 * `read` reads it again (the person may allow the camera in the phone's settings and come back).
 */
import { useCameraPermissions } from "expo-camera";
import { useEffect, useState } from "react";

import { type CameraAsks, type CameraStep, cameraStep } from "./camera-ask.ts";

export function useCameraAsk(): { readonly step: CameraStep; readonly read: () => Promise<unknown> } {
  const [permission, ask, read] = useCameraPermissions();
  const [asks, setAsks] = useState<CameraAsks>("none");
  const step = cameraStep(permission, asks);
  useEffect(() => {
    if (step !== "ask") {
      return;
    }
    setAsks("pending");
    void ask().finally(() => setAsks("done"));
  }, [step, ask]);
  return { step, read };
}
