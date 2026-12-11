import type { RefObject } from "react";

import type { AttachRoute } from "./state";

/** The phone has no clipboard event for pictures and no drag: its pictures come by the "+" (./AddAttachment.tsx). */
export function useDropIn(_frame: RefObject<unknown>, _routes?: RegExp, _own?: AttachRoute): void {}
