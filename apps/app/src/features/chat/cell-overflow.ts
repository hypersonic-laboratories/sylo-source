// A reaction's chip stands above its bubble, over the row above. On iOS and Android the list's rows clip nothing, so there is nothing to
// do; the web twin (./cell-overflow.web.ts) lets the chip out of its row's box.
import type { RefObject } from "react";

/** While `isOver`, what the row holding `inside` draws above its own box shows over the row above. */
export function useDrawsOverRowAbove(_inside: RefObject<unknown>, _isOver: boolean): void {}
