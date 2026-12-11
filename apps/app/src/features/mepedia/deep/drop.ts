/** Dropping files on the page is a browser thing: on a phone there is nothing to drop on, so this does nothing. (The web's is ./drop.web.ts.) */
import type { RefObject } from "react";

import type { ByteSource } from "./zip";

export function useFileDrop(_ref: RefObject<unknown>, _onFiles: (files: ByteSource[]) => void, _enabled: boolean): boolean {
  return false;
}
