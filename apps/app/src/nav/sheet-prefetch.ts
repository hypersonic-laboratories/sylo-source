/**
 * Your Sylo and Settings mount when they are opened, so their code is loaded on the press-in of the control that opens them: the finger is
 * down for tens of milliseconds before the tap lands, and that time evaluates the modules (nothing is mounted, nothing is drawn). Each runs
 * once. Metro's inline requires make a `require` here the module's first evaluation; the router's own later require finds it done.
 */
const done = new Set<string>();

function once(key: string, load: () => void) {
  if (done.has(key)) return;
  done.add(key);
  try {
    load();
  } catch {
    // a failed early load is retried by the router's own require at the tap
    done.delete(key);
  }
}

/** The press-in of anything that opens Your Sylo's sheet. */
export function prefetchYourSylo() {
  once("sylo", () => {
    require("@/features/sylo/YourSyloScreen");
  });
}

/** The press-in of anything that opens Settings. */
export function prefetchSettings() {
  once("settings", () => {
    require("@/screens/settings/_layout");
    require("@/features/settings/SettingsScreen");
  });
}
