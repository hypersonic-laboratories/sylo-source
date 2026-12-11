/**
 * The three clay keys of the key forge, one per thing actually made in this flow.
 *
 * Art: the blue key cut out of assets/clay/keys.webp (66×112 px, 2× master, sharp to 33×56 pt);
 * lilac and coral are colour-remapped copies (ffmpeg hue / channel swap) so the three read as one
 * family. The coral one is the Emergency Kit, which is why the Kit's peel tab is coral too.
 * The design asks for re-exported masters ≥ 1024 px; these are prototype cuts (noted in the README).
 */
import { t } from "@lingui/core/macro";

export type KeyId = "pod" | "passkey" | "kit";

export const KEY_ART: Record<KeyId, { source: number; title: string }> = {
  pod: {
    source: require("@/assets/clay/key-lilac.png"),
    get title() {
      return t`Pod key`;
    },
  },
  passkey: {
    source: require("@/assets/clay/key-blue.png"),
    get title() {
      return t`Passkey`;
    },
  },
  kit: {
    source: require("@/assets/clay/key-coral.png"),
    get title() {
      return t`Emergency Kit`;
    },
  },
};

export const KEY_ORDER: readonly KeyId[] = ["pod", "passkey", "kit"];

/** Source px 66×112 -> aspect. */
export const KEY_ASPECT = 66 / 112;
