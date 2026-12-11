// A browser task's page still as one of the person's own devices opens it (client protocol, rules 890 to 892): your Sylo sealed it under the
// person's `conversation` keys, this device opens it in the crypto core and takes it apart into the page's host and its JPEG, which must be a
// picture of the size the frame says. The dev device's keys are a file, so only a dev user's own account is opened this way, which production
// refuses (crypto objects spec, rule 63). Nothing here logs, keeps or sends the picture; its caller decides where it goes.
import { isJpegOfSize } from "@sylo/protocol/box/jpeg";
import type { ChatEvent } from "@sylo/protocol/client/session";
import { MAX_STILL_HEIGHT, MAX_STILL_PICTURE_BYTES, MAX_STILL_WIDTH, stillContext, unpackStill } from "@sylo/protocol/client/thumbs";
import type { SigningDevice } from "./device.ts";

/** A page still as the session hears it. */
export type StillEvent = Extract<ChatEvent, { readonly kind: "still" }>;

/** A page still opened: the host its page was on (empty when it had none) and the picture. */
export interface OpenedStill {
  readonly host: string;
  readonly jpeg: Uint8Array;
}

/** What opens your Sylo's page stills for this terminal: a dev device of the dev user's own account, and nothing else. */
export interface StillOpener {
  /** The still opened, or undefined when it doesn't open under this device's keys or isn't a JPEG of its size within the limits. */
  open(still: StillEvent): OpenedStill | undefined;
}

/** Opens a still with the device's `conversation` keys, in the crypto core. */
export class DevStillOpener implements StillOpener {
  readonly #signing: SigningDevice;

  constructor(signing: SigningDevice) {
    this.#signing = signing;
  }

  open(still: StillEvent): OpenedStill | undefined {
    if (still.w > MAX_STILL_WIDTH || still.h > MAX_STILL_HEIGHT) {
      return undefined;
    }
    const packed = this.#signing.openRecord("conversation", stillContext(still.runId, still.at), still.sealed);
    const unpacked = packed === undefined ? undefined : unpackStill(packed);
    if (unpacked === undefined || unpacked.picture.length > MAX_STILL_PICTURE_BYTES || !isJpegOfSize(unpacked.picture, still.w, still.h)) {
      return undefined;
    }
    return { host: unpacked.host, jpeg: unpacked.picture };
  }
}
