// The Kit's store on a phone (modules/sylo-kit-store). Undefined in a binary built before the module, which then offers no "Save it for me".
import { SyloKitStore } from "../../../modules/sylo-kit-store/index.ts";
import { type PlatformKitStore, platformKitStore } from "../recovery/kit-store.ts";

export function platformKit(): PlatformKitStore | undefined {
  return platformKitStore(SyloKitStore);
}
