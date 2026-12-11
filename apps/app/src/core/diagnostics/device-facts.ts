// Which device and OS wrote the log, as the protocol's `app` and the `app.launch` entry say them: a model ("Pixel 7 Pro", printable ASCII) and an
// OS as a code ("android-34", "ios-17.4"). Read from the platform by build-source.ts; this file only shapes the readings, so the tests can give any.

export interface DeviceReadings {
  readonly platform: string;
  /** The device's marketing model (expo-device), or the model Android names itself (`Platform.constants.Model`). */
  readonly model: string | null | undefined;
  /** `Platform.Version`: Android's API level, iOS's version string; the web has none. */
  readonly platformVersion: string | number | null | undefined;
  readonly osName: string | null | undefined;
  readonly osVersion: string | null | undefined;
}

export interface DeviceFacts {
  /** 1 to 64 printable ASCII characters. */
  readonly model?: string;
  /** A code of 1 to 64 letters, digits and `_ . : -`. */
  readonly os?: string;
}

const CODE_UNSAFE = /[^A-Za-z0-9_.:-]+/g;

/** `text` as a code: runs of anything a code can't hold become one `_`. */
export function asCode(text: string): string {
  return text
    .trim()
    .replace(CODE_UNSAFE, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
}

export function deviceFacts(readings: DeviceReadings): DeviceFacts {
  const model = (readings.model ?? "")
    .replace(/[^\x20-\x7e]+/g, " ")
    .trim()
    .slice(0, 64)
    .trim();
  const version = readings.platformVersion ?? readings.osVersion;
  const name = readings.platform === "web" ? (readings.osName ?? "web") : readings.platform;
  const os = asCode([name, version].filter((part) => part !== null && part !== undefined && part !== "").join("-"));
  return { ...(model === "" ? {} : { model }), ...(os === "" ? {} : { os }) };
}
