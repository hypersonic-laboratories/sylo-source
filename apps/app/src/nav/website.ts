/** Whether this is the website in a wide window (./website.web.ts): a phone and the desktop app are not. */
export function useWebsiteWide(): boolean {
  return false;
}

/** Whether this is a wide web window, the website's or the desktop app's (./website.web.ts): a phone is not. */
export function useBesideWindow(): boolean {
  return false;
}
