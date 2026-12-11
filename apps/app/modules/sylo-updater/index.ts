/**
 * sylo-updater (Android only): the native half of a build that updates itself. It exists only in builds made to do that (Sylo Dev, and a
 * sideloaded build if one is ever made): app.plugin.js links it, and adds REQUEST_INSTALL_PACKAGES, in those alone. A Play or App Store
 * build has neither the module nor the permission, so there `SyloUpdater` is null and nothing in src/core/self-update does anything.
 *
 *   SyloUpdater?.canInstallPackages()       // "Install unknown apps" is allowed for this app
 *   SyloUpdater?.openInstallSettings()      // the one Settings page that allows it
 *   await SyloUpdater?.sha256(fileUri)      // a downloaded APK's digest, streamed natively
 *   SyloUpdater?.installApk(fileUri)        // hand it to the system package installer
 *   SyloUpdater?.installVerified(uri, sha256) // a private copy, hashed as it is made
 *   SyloUpdater?.startDownload(...)         // the system's DownloadManager carries the build, with the app closed if need be
 *   SyloUpdater?.downloadStatus(id)         // queued / running / paused / done / failed / gone, and the bytes
 *   SyloUpdater?.currentDownload()          // the transfer an earlier run started, or null
 *   SyloUpdater?.cancelDownload()           // stop it and delete what it had
 *   SyloUpdater?.cleanDownloads(running)    // the app runs build `running`: spent transfers and files go
 *   SyloUpdater?.dismissNotice()            // take down the "downloaded" notification
 *
 * A binary built before the download functions existed has the first four only: the JavaScript checks for `startDownload` and, without it,
 * downloads in the app as it always did (that download stops when the app does).
 *
 * Also null on the web and iOS, and in a binary built before this module existed.
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class SyloUpdaterModule extends NativeModule {
  canInstallPackages(): boolean;
  openInstallSettings(): void;
  sha256(fileUri: string): Promise<string>;
  installApk(fileUri: string): void;
  /**
   * Copies the file into the app's private cache while hashing the bytes copied, and opens the installer on the copy; rejects, and deletes
   * both, when they are not `sha256`. Absent in a binary built before background downloads.
   */
  installVerified?(fileUri: string, sha256: string): Promise<void>;
  /** Absent in a binary built before background downloads. */
  startDownload?(url: string, fileName: string, title: string, versionCode: number, sha256: string, size: number, meta: string): NativeTransfer;
  downloadStatus?(id: number): { state: NativeTransferState; written: number; total: number };
  currentDownload?(): NativeTransfer | null;
  cancelDownload?(): void;
  cleanDownloads?(running: number): void;
  dismissNotice?(): void;
}

export type NativeTransferState = "queued" | "running" | "paused" | "done" | "failed" | "gone";

/** A transfer the system holds: its id, the file it lands in, the build it is for, and the manifest it was started with (JSON). */
export interface NativeTransfer {
  id: number;
  path: string;
  versionCode: number;
  meta: string;
  /** The receiver checked the file's size and digest while the app was closed. */
  verified: boolean;
}

export const SyloUpdater = requireOptionalNativeModule<SyloUpdaterModule>("SyloUpdater");
