/** Small values kept on this device: in the iOS Keychain or Android Keystore, and in the browser's local storage on the web. */
export interface DeviceStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  /** The namespace it keeps its values in, on an install that may move between a server's and the cloud's: two stores of one name are one place. */
  readonly space?: string | undefined;
}

/** A store in memory, for tests. */
export function memoryStore(): DeviceStore {
  const values = new Map<string, string>();
  return {
    get: async (key) => values.get(key),
    set: async (key, value) => {
      values.set(key, value);
    },
    delete: async (key) => {
      values.delete(key);
    },
  };
}
