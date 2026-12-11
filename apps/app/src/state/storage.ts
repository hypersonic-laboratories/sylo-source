/**
 * Persistence: one MMKV instance (localStorage on web via MMKV's web build) and a zustand
 * `StateStorage` adapter. Never store secrets here (keys, Kit words, codes): those go through
 * expo-secure-store / @sylo/keys.
 */
import { createMMKV } from "react-native-mmkv";
import { createJSONStorage, type StateStorage } from "zustand/middleware";

export const kv = createMMKV({ id: "sylo" });

const mmkvStorage: StateStorage = {
  getItem: (name) => kv.getString(name) ?? null,
  setItem: (name, value) => kv.set(name, value),
  removeItem: (name) => {
    kv.remove(name);
  },
};

/** Use with zustand `persist`: `storage: zustandStorage`. */
export const zustandStorage = createJSONStorage(() => mmkvStorage);
