/** Node has no device: expo-localization reads `__DEV__` and native modules at import, so a test gets a device with no language (English, as the tests run). */
export function useLocales() {
  return [] as { languageTag: string }[];
}
export function getLocales() {
  return [] as { languageTag: string }[];
}
