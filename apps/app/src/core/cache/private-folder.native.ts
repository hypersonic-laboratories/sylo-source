import { SyloKeys } from "../../../modules/sylo-keys/index.ts";

/** The folder `name` of this phone's that no backup holds, made when it isn't there; none in a binary from before it, or when the phone can't promise that. */
export function privateFolder(name: string): string | undefined {
  try {
    return SyloKeys?.privateFolder?.(name);
  } catch {
    return;
  }
}
