import type { StickerFinish } from "@sylo/protocol/client/stickers";

import type { Scheme } from "../../../design/tokens";

/** A filmed sticker image with its finish over it, or its locked silhouette (./StickerImage, ./StickerImage.web). */
export type StickerImageProps = {
  /** The bundled image (./image.ts `stickerImageOf`). */
  source: number;
  /** The side of the square it's drawn in (pt). */
  size: number;
  finish: StickerFinish;
  /** Degrees the sticker is tilted, which the holo sheen follows. */
  tilt: number;
  /** Play the light sweep once as it appears (foil and holo). */
  shine: boolean;
  /** The scheme it's drawn for (the shadows are lighter on dark). */
  scheme: Scheme;
  /** Pressed in the book: the ambient shadow drops and spreads. */
  lifted?: boolean;
  /** Locked: the image drawn as one flat shape in this colour (./raise.ts `silhouetteColor`): no border, shadow, finish or light. */
  silhouette?: string;
};
