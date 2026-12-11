import { useSyncExternalStore } from "react";
import { detailSetting } from "./detail-setting.ts";

/** Whether "Include error text" is on for this device, and the way to change it. */
export function useDetailSetting(): readonly [boolean, (isOn: boolean) => void] {
  const isOn = useSyncExternalStore(detailSetting.subscribe, detailSetting.get, detailSetting.get);
  return [isOn, (next) => detailSetting.set(next)];
}
