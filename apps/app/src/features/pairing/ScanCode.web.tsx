/**
 * The web build has no scanner of ours: a browser types codes, and the camera's code reader stays in the phone builds, so the web never
 * bundles it. Nothing on the web offers Scan a code outside the sample-data build; reached anyway, the page says to type the code.
 */
import { type ScanCodeProps, ScanPage } from "./scan-parts";

export function ScanCode({ onType, onShow, onBack }: ScanCodeProps) {
  return <ScanPage status="none" isStray={false} onType={onType} onShow={onShow} onBack={onBack} />;
}
