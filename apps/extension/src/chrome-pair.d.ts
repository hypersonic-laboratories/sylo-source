// More of the extension APIs the pairing calls, declared beside the others.
// biome-ignore-all lint/style/noNamespace: `chrome` is a global namespace of the browser's, and its declaration can only be one.
declare namespace chrome {
  export namespace runtime {
    interface Port {
      readonly name: string;
      readonly sender?: { readonly id?: string; readonly url?: string };
      postMessage(message: unknown): void;
      disconnect(): void;
      readonly onMessage: { addListener(listener: (message: unknown) => void): void };
      readonly onDisconnect: { addListener(listener: () => void): void };
    }
    function connect(connectInfo: { name: string }): Port;
    function getPlatformInfo(): Promise<{ os: string; arch: string }>;
    const onConnect: { addListener(listener: (port: Port) => void): void };
    const onInstalled: { addListener(listener: (details: { reason: string }) => void): void };
  }
  export namespace action {
    function setBadgeText(details: { text: string }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string }): Promise<void>;
  }
  export namespace storage {
    const onChanged: { addListener(listener: (changes: Record<string, { oldValue?: unknown; newValue?: unknown }>, area: string) => void): void };
  }
}
