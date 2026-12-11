/** Each computer's list of models is kept in the app's sealed cache (core/cache): wiped with it at sign-out. Apart from ./models.ts so the store and its tests need no native storage. */
import { keepInCache } from "@/core/cache/cache";

import { bounded, isKeptModels, type KeptModels, MODELS_SLOT, useModels } from "./models";

/** Keeps the store in its slot: merged under anything already told when the cache opens, written a moment after each change. */
export function keepModels(): () => void {
  return keepInCache(useModels, MODELS_SLOT, {
    renamedFrom: "remote-models",
    pick: (state): KeptModels => ({ v: 1, hosts: state.hosts }),
    isValue: isKeptModels,
    restore: (kept) => useModels.setState((s) => ({ hosts: bounded({ ...kept.hosts, ...s.hosts }) })),
    hasLive: () => false,
    worth: (value) => Object.keys(value.hosts).length > 0,
  });
}
