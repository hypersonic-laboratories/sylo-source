/** The part of an app's manifest the host reads: what the bridge may let the app call. The full manifest belongs to the app store. */
export type HostManifest = {
  name: string;
  /** Capabilities the person granted, as the manifest names them ("ai", "files", "notify", "memory.read"). */
  capabilities?: readonly string[];
  /** The app's own tables, by name. */
  tables?: Readonly<Record<string, unknown>>;
};

/** One capability as the grant sheet lists it: the app's own `why` beside a plain name, marked when it reaches the person's data, their Mac, their accounts or the browser. */
export type SheetCapability = {
  readonly api: string;
  readonly label: string;
  readonly why: string;
  readonly sensitive: boolean;
  /** The plain line a host capability carries beside the app's own `why`. */
  readonly note?: string;
  /** The sites a `net` grant covers, one chip each. */
  readonly sites?: readonly string[];
};
