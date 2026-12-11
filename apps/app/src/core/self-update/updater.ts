/**
 * The device's side of a build that updates itself (rules and machine: updater-core.ts): where the manifest is, how it is fetched, where the
 * file is downloaded to, and the native module that checks and installs it. Android only, and only in a build that carries the module
 * (modules/sylo-updater): anywhere else `updater.enabled` is false and nothing here does anything. Kept free of the app's own stores so the
 * "Update Sylo Dev" screen, which runs before the app loads, can use it.
 */
import * as Application from "expo-application";
import { Directory, File, Paths } from "expo-file-system";
import { useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";
import { type NativeTransfer, SyloUpdater } from "../../../modules/sylo-updater/index.ts";
import { devUpdateUrlSetting } from "../config/build-settings.ts";
import { bundleUrl } from "./bundle-url.ts";
import { manifestAddress, versionCodeOf } from "./manifest.ts";
import { type Downloader, type Installer, type Transfer, type TransferState, UpdaterCore, type UpdaterPorts, type UpdateSnapshot } from "./updater-core.ts";

const FOLDER = "sylo-update";
const FETCH_TIMEOUT_MS = 15_000;

const native = Platform.OS === "android" ? SyloUpdater : null;
const installer: Installer | null =
  native === null
    ? null
    : {
        canInstallPackages: () => native.canInstallPackages(),
        openInstallSettings: () => native.openInstallSettings(),
        sha256: (path) => native.sha256(path),
        installApk: async (path, sha256) => (native.installVerified ? await native.installVerified(path, sha256) : native.installApk(path)),
      };

const asTransfer = (t: NativeTransfer): Transfer => ({ id: String(t.id), path: t.path, versionCode: t.versionCode, meta: t.meta });

/** The system's DownloadManager (modules/sylo-updater): the transfer outlives the app being switched away from or closed. */
function systemDownloader(module: NonNullable<typeof native>): Downloader | null {
  const { startDownload, downloadStatus, currentDownload, cancelDownload, cleanDownloads, dismissNotice } = module;
  if (!startDownload || !downloadStatus || !currentDownload || !cancelDownload || !cleanDownloads || !dismissNotice) {
    return null;
  }
  return {
    start: (manifest, title) =>
      asTransfer(
        startDownload.call(
          module,
          manifest.url,
          `sylo-dev-${manifest.versionCode}.apk`,
          title,
          manifest.versionCode,
          manifest.sha256,
          manifest.size,
          JSON.stringify(manifest),
        ),
      ),
    status: (transfer) => downloadStatus.call(module, Number(transfer.id)),
    current: () => {
      const held = currentDownload.call(module);
      return held === null ? null : asTransfer(held);
    },
    cancel: () => cancelDownload.call(module),
    clean: (running) => cleanDownloads.call(module, running),
    dismissNotice: () => dismissNotice.call(module),
  };
}

/**
 * For a binary built before background downloads: the download runs in the app, as it always did, and stops when the app does (the next
 * launch starts it again). It has the same shape, so the machine above has one way to go.
 */
function inAppDownloader(): Downloader {
  let held: { transfer: Transfer; state: TransferState; written: number; total: number } | null = null;
  const folder = () => new Directory(Paths.cache, FOLDER);
  return {
    start: (manifest) => {
      if (held !== null && held.transfer.versionCode === manifest.versionCode && held.state !== "failed") {
        return held.transfer;
      }
      folder().create({ intermediates: true, idempotent: true });
      const file = new File(Paths.cache, FOLDER, `build-${manifest.versionCode}.apk`);
      const transfer: Transfer = { id: String(manifest.versionCode), path: file.uri, versionCode: manifest.versionCode, meta: JSON.stringify(manifest) };
      const mine = { transfer, state: "running" as TransferState, written: 0, total: manifest.size };
      held = mine;
      if (file.exists && file.size === manifest.size) {
        mine.state = "done";
        mine.written = manifest.size;
        return transfer;
      }
      if (file.exists) {
        file.delete();
      }
      File.downloadFileAsync(manifest.url, file, {
        idempotent: true,
        onProgress: (p) => {
          mine.written = p.bytesWritten;
          mine.total = p.totalBytes;
        },
      }).then(
        () => {
          mine.state = "done";
        },
        () => {
          mine.state = "failed";
        },
      );
      return transfer;
    },
    status: () => (held === null ? { state: "gone", written: 0, total: -1 } : { state: held.state, written: held.written, total: held.total }),
    // nothing outlives the app here: an earlier run's transfer is not looked for
    current: () => held?.transfer ?? null,
    cancel: () => {
      held = null;
    },
    clean: () => {
      if (folder().exists) {
        folder().delete();
      }
    },
    dismissNotice: () => undefined,
  };
}

async function fetchJson(address: string): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetch(address, { headers: { accept: "application/json" }, signal: controller.signal, cache: "no-store" });
    if (!response.ok) {
      throw Object.assign(new Error(`the preview answered ${response.status}.`), { status: response.status });
    }
    return await response.json();
  } catch (error) {
    throw error instanceof Error && error.name === "AbortError" ? new Error("the preview didn't answer in time.") : error;
  } finally {
    clearTimeout(timer);
  }
}

const ports: UpdaterPorts = {
  currentBuild: Platform.OS === "android" ? versionCodeOf(Application.nativeBuildVersion) : null,
  manifestAddress: manifestAddress(devUpdateUrlSetting(), bundleUrl()),
  installer,
  fetchJson,
  downloader: native === null ? null : (systemDownloader(native) ?? inAppDownloader()),
  isActive: () => AppState.currentState === "active",
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: () => Date.now(),
};

export const updater = new UpdaterCore(ports);

/** This build's own name and number, as the strip, About and the Update screen say them. */
export const APP_NAME = Application.applicationName ?? "Sylo";
export const CURRENT_BUILD = ports.currentBuild;

/** The updater's state, re-rendered when it changes. */
export function useUpdater(): UpdateSnapshot {
  return useSyncExternalStore(updater.subscribe, updater.getSnapshot, updater.getSnapshot);
}
