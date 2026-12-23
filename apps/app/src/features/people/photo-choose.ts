/** Choosing the person's own photo, off a phone: never offered there, as only a phone's core makes and seals one (./photo-choose.native.ts). */
export type EncodePhoto = (quality: number) => Promise<Uint8Array | undefined>;

export async function choosePhoto(): Promise<EncodePhoto | undefined> {
  return undefined;
}
