/**
 * Stand-in for react-native-mmkv in the unit tests (the app's and the tools' vitest.config.ts alias to it; a test that mocks the module itself still wins).
 *
 * release.ts asks whether the install is a store build (features/hub/store-now.ts reads what an earlier launch kept), so almost every module that
 * reads a release flag now reaches the storage. The real module needs react-native, which Node cannot parse; this one keeps its values in memory,
 * for the life of the module, as a phone keeps them between launches.
 */
type Value = string | number | boolean | ArrayBuffer;

// biome-ignore lint/style/useNamingConvention: the stand-in keeps the real module's names (react-native-mmkv exports MMKV and createMMKV).
export interface MMKV {
  getString(key: string): string | undefined;
  getNumber(key: string): number | undefined;
  getBoolean(key: string): boolean | undefined;
  getBuffer(key: string): ArrayBuffer | undefined;
  set(key: string, value: Value): void;
  remove(key: string): boolean;
  contains(key: string): boolean;
  clearAll(): void;
}

const disks = new Map<string, Map<string, Value>>();

// biome-ignore lint/style/useNamingConvention: as above.
export function createMMKV(options?: { id?: string }): MMKV {
  const id = options?.id ?? "default";
  const disk = disks.get(id) ?? new Map<string, Value>();
  disks.set(id, disk);
  return {
    getString: (key) => (typeof disk.get(key) === "string" ? (disk.get(key) as string) : undefined),
    getNumber: (key) => (typeof disk.get(key) === "number" ? (disk.get(key) as number) : undefined),
    getBoolean: (key) => (typeof disk.get(key) === "boolean" ? (disk.get(key) as boolean) : undefined),
    getBuffer: (key) => {
      const value = disk.get(key);
      return value instanceof ArrayBuffer ? value : undefined;
    },
    set: (key, value) => {
      disk.set(key, value);
    },
    remove: (key) => disk.delete(key),
    contains: (key) => disk.has(key),
    clearAll: () => disk.clear(),
  };
}
