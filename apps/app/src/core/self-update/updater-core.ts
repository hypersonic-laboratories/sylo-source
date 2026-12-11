/**
 * A build that updates itself (Android, outside the stores): it reads the manifest the preview publishes at every launch and, when it comes
 * to the front, at most every ten minutes (Settings → About asks at once). When the manifest names a higher versionCode, Update hands the
 * download to the system (Android's DownloadManager: it carries on with the app switched away from or closed, resumes when the network
 * returns, and shows its own progress notification), checks the file's SHA-256 natively against the manifest, and hands it to the system
 * package installer. The app does not have to stay open for the download: each launch and each return to the front picks the transfer
 * up again from where the system has it, and the Install card is there when it is ready. The first time, Android wants "Install unknown apps" allowed for the app: the core says so (phase "permission"), opens that one
 * Settings page on request, and carries on by itself when the person comes back with it allowed. The new build is signed with the same key,
 * so it installs over this one and keeps the sign-in.
 *
 *   idle → checking → current | available → downloading → verifying → (permission →) installing
 *                                   ↑                                        │ the installer closed without installing
 *                                   └──────────────── ready ←────────────────┘
 *
 * Everything the device does comes in through `UpdaterPorts`, so the whole machine is tested in Node.
 */
import { t } from "@lingui/core/macro";
import { checkDue, checkFailure, isNewer, originOf, parseManifest, type UpdateManifest } from "./manifest.ts";

export type UpdatePhase = "idle" | "checking" | "current" | "available" | "downloading" | "verifying" | "ready" | "permission" | "installing" | "error";

export interface UpdateSnapshot {
  readonly phase: UpdatePhase;
  readonly manifest: UpdateManifest | null;
  /** 0..1 while downloading. */
  readonly progress: number;
  /** While downloading: the transfer is waiting for the network (or a retry), and the system carries on by itself when it is back. */
  readonly waiting?: boolean | undefined;
  /** Why the download or install failed, in words, while phase is "error". */
  readonly error?: string | undefined;
  /** Why the last check failed, in words, until one succeeds: a background failure stays quiet, About says it. */
  readonly checkError?: string | undefined;
  readonly checkedAt?: number | undefined;
}

/** The native half (modules/sylo-updater); absent in a build that was not made to update itself. */
export interface Installer {
  canInstallPackages(): boolean;
  openInstallSettings(): void;
  /** The lower-case hex SHA-256 of the file at `path`. */
  sha256(path: string): Promise<string>;
  /** Hands the file at `path` to the system package installer, after checking once more that it is still the file with this digest. */
  installApk(path: string, sha256: string): Promise<void>;
}

/** A transfer the system carries: its id, where the file lands, and the build it is for. */
export interface Transfer {
  readonly id: string;
  readonly path: string;
  readonly versionCode: number;
  /** The manifest as it was handed over (JSON), so a later launch can offer the same build with nothing in memory. */
  readonly meta: string;
}

export type TransferState = "queued" | "running" | "paused" | "done" | "failed" | "gone";

/**
 * The download, done by the system so it outlives the app: starts at once and returns, runs with the app in the background or closed,
 * resumes by itself after the network drops, and is asked about, never awaited.
 */
export interface Downloader {
  /** Starts the build's transfer (a transfer already running for this build is kept, not started twice). Throws when it can't be started. */
  start(manifest: UpdateManifest, title: string): Transfer;
  /** Where the transfer is: its state, the bytes so far and in all (total is -1 or 0 until the server says). */
  status(transfer: Transfer): { state: TransferState; written: number; total: number };
  /** The transfer an earlier run started and nothing has cleaned up, or null. */
  current(): Transfer | null;
  /** Stops the transfer and removes what it had. */
  cancel(transfer: Transfer): void;
  /** The app runs build `running`: transfers and files for it or anything older are spent. */
  clean(running: number): void;
  /** Takes down the "downloaded" notification the system may have posted while the app was away. */
  dismissNotice(): void;
}

export interface UpdaterPorts {
  /** This build's versionCode, or null when it can't be read. */
  readonly currentBuild: number | null;
  /** Where the manifest is, or null when this build has no update source. */
  readonly manifestAddress: string | null;
  /** Null: this build cannot install an update itself. */
  readonly installer: Installer | null;
  /** GETs the manifest; rejects with an Error (its `status` set for an HTTP answer). */
  fetchJson(address: string): Promise<unknown>;
  /** The system's download; null when this build can't hand one over. */
  readonly downloader: Downloader | null;
  /** True while the app is in front: only then is the installer opened by itself (Android refuses it from the background). */
  isActive(): boolean;
  /** Resolves after `ms`. */
  sleep(ms: number): Promise<void>;
  now(): number;
}

const BUSY: readonly UpdatePhase[] = ["checking", "downloading", "verifying", "installing"];
const RETRY_AFTER_MS: readonly number[] = [20_000, 90_000];
/** How often the transfer is asked how far it is while the app is open. */
const POLL_MS = 500;

export class UpdaterCore {
  readonly #ports: UpdaterPorts;
  readonly #listeners = new Set<() => void>();
  #snapshot: UpdateSnapshot = { phase: "idle", manifest: null, progress: 0 };
  #retries = 0;
  /** A check is waiting on the manifest. Apart from the phase: a kept offer stays "available" while a check reads behind it. */
  #checking: boolean = false;
  /** Update was pressed while a check was reading: it starts when the check ends, if the offer still stands. */
  #tapped: boolean = false;
  #retryTimer: ReturnType<typeof setTimeout> | undefined;
  /** The transfer being followed, so a second follower never starts beside it. */
  #following: Transfer | null = null;
  /** Where the verified file is, for the installer. */
  #apk: string | null = null;

  constructor(ports: UpdaterPorts) {
    this.#ports = ports;
  }

  /** True when this build has somewhere to look and a way to install: only then does anything here do anything. */
  get enabled(): boolean {
    return this.#ports.installer !== null && this.#ports.downloader !== null && this.#ports.manifestAddress !== null && this.#ports.currentBuild !== null;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  readonly getSnapshot = (): UpdateSnapshot => this.#snapshot;

  /** True when the manifest names a build newer than this one (offered in About even after the strip was closed). */
  get hasUpdate(): boolean {
    return this.enabled && isNewer(this.#snapshot.manifest, this.#ports.currentBuild);
  }

  #set(patch: Partial<UpdateSnapshot>): void {
    this.#snapshot = { ...this.#snapshot, ...patch };
    for (const listener of this.#listeners) {
      listener();
    }
  }

  #busy(): boolean {
    return this.#checking || BUSY.includes(this.#snapshot.phase);
  }

  /**
   * The newer build an earlier run found, as the app kept it: offered from the first frame of this launch, so the strip is there before the
   * screen draws and never pushes it down later. Taken only when it still reads as a manifest from this build's own update host and names a
   * build newer than this one; the download is checked against its SHA-256 as always.
   */
  restoreKnown(raw: unknown): void {
    if (!this.enabled || this.#snapshot.phase !== "idle") {
      return;
    }
    const manifest = this.#manifestOf(raw);
    if (manifest !== null && isNewer(manifest, this.#ports.currentBuild)) {
      this.#set({ phase: "available", manifest });
    }
  }

  /** A manifest as the app keeps it (its file address absolute), when it still reads as one from this build's own update host. */
  #manifestOf(raw: unknown): UpdateManifest | null {
    const { manifestAddress } = this.#ports;
    const origin = originOf(manifestAddress);
    if (manifestAddress === null || origin === null || raw === null || typeof raw !== "object") {
      return null;
    }
    const url = (raw as Record<string, unknown>).url;
    if (typeof url !== "string" || !url.startsWith(`${origin}/`)) {
      return null;
    }
    return parseManifest({ ...raw, url: url.slice(origin.length) }, manifestAddress);
  }

  /**
   * Asks for the newest build. `force` (About's Check for updates) ignores the ten-minute spacing; `launch` ignores the spacing only
   * (a cold start always asks). A failed check never moves `checkedAt`, so the next foreground asks again; About says what happened, and
   * a failed launch check tries again shortly (the radio is often not up in the first seconds of a cold start).
   */
  async check({ force = false, launch = false }: { force?: boolean; launch?: boolean } = {}): Promise<void> {
    const { manifestAddress, currentBuild } = this.#ports;
    if (!this.enabled || manifestAddress === null || currentBuild === null || this.#busy()) {
      return;
    }
    if (!this.#mayAsk(force, launch)) {
      return;
    }
    // a newer build already on offer stays on offer while a background check reads behind it: the strip neither blinks nor moves
    if (force || this.#snapshot.phase !== "available") {
      this.#set({ phase: "checking", error: undefined });
    }
    this.#checking = true;
    try {
      const manifest = parseManifest(await this.#ports.fetchJson(manifestAddress), manifestAddress);
      if (manifest === null) {
        throw new Error(t`The update notice wasn't readable.`);
      }
      if (this.#checkMayLand()) {
        this.#land(manifest, currentBuild);
      }
    } catch (error) {
      if (this.#checkMayLand()) {
        this.#checkFailed(error, force, currentBuild);
      }
    } finally {
      this.#checking = false;
      this.#startTapped();
    }
  }

  #land(manifest: UpdateManifest, currentBuild: number): void {
    let phase: UpdatePhase = "current";
    if (isNewer(manifest, currentBuild)) {
      // a tap waiting on this check keeps the strip busy: the phase never passes through "available" on the way to its download
      phase = this.#tapped ? "downloading" : "available";
    }
    this.#set({ phase, manifest, checkedAt: this.#ports.now(), checkError: undefined });
  }

  /** The check ended: a tap made meanwhile starts the download if the build is still on offer (it is dropped when the check found nothing newer). */
  #startTapped(): void {
    if (!this.#tapped) {
      return;
    }
    this.#tapped = false;
    if (this.hasUpdate && (this.#snapshot.phase === "available" || this.#snapshot.phase === "downloading")) {
      // busy before the download reads the manifest again, so a second tap meanwhile finds it running
      this.#set({ phase: "downloading", progress: 0, error: undefined });
      void this.#download();
    }
  }

  #mayAsk(force: boolean, launch: boolean): boolean {
    const s = this.#snapshot;
    if (!force && !launch && !checkDue(s.checkedAt, this.#ports.now())) {
      return false;
    }
    // a build already downloaded, or waiting on the permission, keeps its place; only a forced check reads behind it
    return force || (s.phase !== "ready" && s.phase !== "permission");
  }

  /** An answer lands only while nothing has moved on from the check: a download, install or error that started since keeps its place. */
  #checkMayLand(): boolean {
    const { phase } = this.#snapshot;
    return phase === "available" || phase === "checking" || phase === "idle" || (this.#tapped && phase === "downloading");
  }

  #checkFailed(error: unknown, force: boolean, currentBuild: number): void {
    const reason = checkFailure(error);
    if (reason === null) {
      // nothing published is an answer, not a failure
      this.#set({ phase: "current", manifest: null, checkedAt: this.#ports.now(), checkError: undefined });
      return;
    }
    // a newer build already known stays on offer even though this check failed
    const known = this.#snapshot.manifest;
    this.#set({ phase: known !== null && isNewer(known, currentBuild) ? "available" : "idle", checkError: t`Couldn't check: ${reason}` });
    if (!force) {
      this.#scheduleRetry();
    }
  }

  #scheduleRetry(): void {
    const wait = RETRY_AFTER_MS[this.#retries];
    if (this.#retryTimer !== undefined || wait === undefined) {
      return;
    }
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = undefined;
      this.#retries += 1;
      void this.check({ launch: true });
    }, wait);
  }

  /** The app started: spent downloads go, a transfer the system kept going while the app was closed is picked up, the first check runs. */
  start(): void {
    if (!this.enabled) {
      return;
    }
    // a download only ever holds a build newer than the one that fetched it: once running, the old file is spent
    try {
      const { downloader, currentBuild } = this.#ports;
      if (currentBuild !== null) {
        downloader?.clean(currentBuild);
      }
    } catch {
      // the folder is the system's to clean; a leftover file costs nothing but space
    }
    this.#retries = 0;
    this.resume();
    void this.check({ launch: true });
  }

  stop(): void {
    if (this.#retryTimer !== undefined) {
      clearTimeout(this.#retryTimer);
      this.#retryTimer = undefined;
    }
  }

  /** The app came to the front. */
  foreground(): void {
    const { phase } = this.#snapshot;
    // back from Settings with installs allowed: carry on; still not allowed: stay on the ask
    if (phase === "permission" && this.#ports.installer?.canInstallPackages()) {
      this.install();
    } else if (phase === "installing") {
      // back from the installer and still running this build: it was cancelled; the download stays, ready to install
      this.#set({ phase: "ready" });
    } else {
      if (phase === "ready") {
        // the person is here: the notification that said the build was downloaded has done its work
        this.#ports.downloader?.dismissNotice();
      }
      this.resume();
      void this.check();
    }
  }

  /** The manifest as it stands now: the one held can be hours old, its build since replaced, and the server keeps only the newest few files. */
  async #newestManifest(held: UpdateManifest): Promise<UpdateManifest> {
    const { manifestAddress, currentBuild } = this.#ports;
    if (manifestAddress === null || currentBuild === null) {
      return held;
    }
    try {
      const fresh = parseManifest(await this.#ports.fetchJson(manifestAddress), manifestAddress);
      return fresh !== null && isNewer(fresh, currentBuild) ? fresh : held;
    } catch {
      return held;
    }
  }

  /** Hand the manifest's build to the system to download, then verify it and (with the app in front) hand it to the installer. */
  async update(): Promise<void> {
    const { installer } = this.#ports;
    if (this.#snapshot.manifest === null || BUSY.includes(this.#snapshot.phase)) {
      return;
    }
    if (installer === null || this.#ports.downloader === null) {
      this.#set({ phase: "error", error: t`This copy can't install updates itself.` });
      return;
    }
    if (this.#checking) {
      // a dead button is worse than a short wait: the strip turns busy now, and the download starts when the check ends
      this.#tapped = true;
      this.#set({ phase: "downloading", progress: 0, error: undefined });
      return;
    }
    this.#set({ phase: "checking", error: undefined });
    await this.#download();
  }

  async #download(): Promise<void> {
    const { downloader, installer } = this.#ports;
    if (installer === null || downloader === null || this.#snapshot.manifest === null) {
      return;
    }
    const manifest = await this.#newestManifest(this.#snapshot.manifest);
    this.#set({ manifest });
    let transfer: Transfer;
    try {
      transfer = downloader.start(manifest, t`Downloading the update`);
    } catch (error) {
      this.#fail(error, t`The update didn't download. Try again.`);
      return;
    }
    this.#set({ phase: "downloading", progress: 0, waiting: false, error: undefined });
    await this.#follow(transfer, manifest, true);
  }

  /**
   * Picks up the transfer the system holds for this build, from where it is: still running (follow it), finished while the app was away
   * (check the file, then offer Install), or gone (the offer stands). Does nothing while a transfer is already being followed, or while
   * the card is busy with something else.
   */
  resume(): void {
    const { downloader, currentBuild } = this.#ports;
    const { phase, manifest: known } = this.#snapshot;
    if (!this.enabled || downloader === null || this.#following !== null || this.#checking) {
      return;
    }
    if (phase !== "idle" && phase !== "available" && phase !== "current" && phase !== "downloading") {
      return;
    }
    let transfer: Transfer | null;
    try {
      transfer = downloader.current();
    } catch {
      return;
    }
    if (transfer === null) {
      if (phase === "downloading") {
        this.#set({ phase: "available" });
      }
      return;
    }
    let meta: unknown = null;
    try {
      meta = JSON.parse(transfer.meta);
    } catch {
      // a record that does not read is a transfer that cannot be checked: dropped below
    }
    const manifest = known !== null && known.versionCode === transfer.versionCode ? known : this.#manifestOf(meta);
    if (
      manifest === null ||
      !isNewer(manifest, currentBuild) ||
      manifest.versionCode !== transfer.versionCode ||
      (known !== null && known.versionCode > manifest.versionCode)
    ) {
      // not a build this one should move to, or one that a newer build has since replaced
      this.#drop(transfer);
      return;
    }
    this.#set({ phase: "downloading", manifest, progress: 0, waiting: false, error: undefined });
    void this.#follow(transfer, manifest, false);
  }

  #drop(transfer: Transfer): void {
    try {
      this.#ports.downloader?.cancel(transfer);
    } catch {
      // nothing more to do for a transfer the system no longer knows
    }
  }

  /** Asks the system how far the transfer is until it ends, then checks the file. `install`: the person pressed Install in this run. */
  async #follow(transfer: Transfer, manifest: UpdateManifest, install: boolean): Promise<void> {
    const { downloader, installer } = this.#ports;
    if (downloader === null || installer === null || this.#following !== null) {
      return;
    }
    this.#following = transfer;
    try {
      if (!(await this.#untilDone(transfer, manifest, downloader))) {
        return;
      }
      this.#set({ phase: "verifying", progress: 1, waiting: false });
      if ((await installer.sha256(transfer.path)) !== manifest.sha256) {
        this.#drop(transfer);
        throw new Error(t`The download didn't match what was published. Try again.`);
      }
      downloader.dismissNotice();
      this.#apk = transfer.path;
      this.#set({ phase: "ready" });
      // Android refuses to open the installer from the background: a build that finished while the app was away waits as "ready", with its Install card
      if (install && this.#ports.isActive()) {
        this.install();
      }
    } catch (error) {
      this.#fail(error, t`The update didn't download. Try again.`);
    } finally {
      this.#following = null;
    }
  }

  /** Polls the system until the transfer is done (true), or the card has moved on from downloading (false). Throws when the transfer stopped. */
  async #untilDone(transfer: Transfer, manifest: UpdateManifest, downloader: Downloader): Promise<boolean> {
    for (;;) {
      const { state, written, total } = downloader.status(transfer);
      if (state === "done") {
        return true;
      }
      if (state === "failed" || state === "gone") {
        this.#drop(transfer);
        throw new Error(t`The download stopped. Try again.`);
      }
      const whole = total > 0 ? total : manifest.size;
      this.#set({ phase: "downloading", progress: Math.min(1, Math.max(0, written / whole)), waiting: state === "paused" });
      await this.#ports.sleep(POLL_MS);
      if (this.#snapshot.phase !== "downloading") {
        return false;
      }
    }
  }

  #fail(error: unknown, fallback: string): void {
    this.#set({ phase: "error", waiting: false, error: error instanceof Error && error.message !== "" ? error.message : fallback });
  }

  /** Hands the verified file to the package installer, or asks for the permission first. */
  install(): void {
    const { manifest } = this.#snapshot;
    const { installer } = this.#ports;
    if (manifest === null || installer === null) {
      return;
    }
    if (!installer.canInstallPackages()) {
      this.#set({ phase: "permission" });
      return;
    }
    const path = this.#apk ?? this.#ports.downloader?.current()?.path ?? null;
    if (path === null) {
      this.#set({ phase: "error", error: t`The download is gone. Try again.` });
      return;
    }
    this.#set({ phase: "installing" });
    // the copy the installer is given is made and checked off the JavaScript thread: the card stays "installing" until it is open, or says why not
    const fail = (error: unknown) => this.#fail(error, t`Android didn't open the installer. Try again.`);
    try {
      installer.installApk(path, manifest.sha256).catch(fail);
    } catch (error) {
      fail(error);
    }
  }

  /** The one Settings hop: "Install unknown apps" → allow this app. */
  openPermission(): void {
    this.#ports.installer?.openInstallSettings();
  }
}
