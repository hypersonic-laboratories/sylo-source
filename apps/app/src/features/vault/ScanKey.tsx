/** The web build has no camera of ours: a key is typed there. iOS and Android take ScanKey.native.tsx. */
export const CAN_SCAN_KEY = false;

export function ScanKey(_props: { onKey: (key: string) => void }) {
  return null;
}
