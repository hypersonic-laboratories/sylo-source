// Importing another password manager's export on a computer (crypto objects spec, rule 194): the system's chooser is the app's own, native, and
// it holds the path of what the person picks; this page gets only the number of the pick. The crypto core reads the file itself when the page
// asks it to import that pick (`crypto/import/<instance>/<pick>` of the app's scheme, native-door.ts), so no password in the file passes through
// this page, and the page can never name a file of its own. The file is the person's, where they keep it: it is deleted only if they ask.
import type { ImportPlatform, PickedFile } from "../vault/import-file.ts";
import type { DeviceInvoke } from "./native-door.ts";

function isMap(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The pick a file the person chose is held under, if the app answered with one that is whole. */
function tokenOf(answer: Record<string, unknown>): number | undefined {
  const token = answer.token;
  return typeof token === "number" && Number.isSafeInteger(token) && token > 0 ? token : undefined;
}

/** The import chooser over the window's commands `invoke`. */
export function desktopImportPlatform(invoke: DeviceInvoke): ImportPlatform {
  return {
    pick: async () => {
      let answer: unknown;
      try {
        answer = await invoke("crypto_import_pick", {});
      } catch {
        return { unavailable: true };
      }
      if (!isMap(answer)) {
        return { unavailable: true };
      }
      if (answer.ok !== true) {
        // A chosen file with no path the app can read is the file's mistake; no chooser on this system is the system's.
        return answer.code === "ERR_FAILURE" ? { uri: "unreadable:" } : { unavailable: true };
      }
      if (answer.token === null) {
        return undefined;
      }
      const token = tokenOf(answer);
      return token === undefined ? { uri: "unreadable:" } : { uri: `pick:${token}`, handle: String(token) };
    },
    // The file stays where the person keeps it. The app drops its hold of the pick when the page loads again.
    discard: async () => undefined,
    erase: async (picked: PickedFile) => {
      const token = Number(picked.handle);
      if (!Number.isSafeInteger(token) || token <= 0) {
        return false;
      }
      try {
        const answer = await invoke("crypto_import_erase", { token, delete: true });
        return isMap(answer) && answer.ok === true;
      } catch {
        return false;
      }
    },
  };
}
