// The few extension APIs this extension calls, typed narrowly: the package takes no dependency on Chrome's full type package.
// biome-ignore-all lint/style/noNamespace: `chrome` is a global namespace of the browser's, and its declaration can only be one.
declare namespace chrome {
  export namespace runtime {
    const id: string;
    // biome-ignore lint/style/useNamingConvention: Chrome names it so.
    function getURL(path: string): string;
    const lastError: { message?: string } | undefined;
    function reload(): void;
    function getManifest(): { update_url?: string };
    interface MessageSender {
      id?: string;
      url?: string;
    }
    interface ExternalSender {
      origin?: string;
      id?: string;
    }
    const onMessageExternal: {
      addListener(listener: (message: unknown, sender: ExternalSender, respond: (reply?: unknown) => void) => boolean | undefined): void;
    };
    const onMessage: { addListener(listener: (message: unknown, sender: MessageSender, respond: (reply?: unknown) => void) => boolean | undefined): void };
    function sendMessage(message: unknown): Promise<unknown>;
    function sendNativeMessage(application: string, message: object): Promise<unknown>;
    const onStartup: { addListener(listener: () => void): void };
    function requestUpdateCheck(): Promise<{ status: "throttled" | "no_update" | "update_available"; version?: string }>;
    const onUpdateAvailable: { addListener(listener: (details: { version?: string }) => void): void };
  }
  export namespace _debugger {
    interface Debuggee {
      tabId?: number;
      targetId?: string;
      sessionId?: string;
    }
    interface TargetInfo {
      id: string;
      tabId?: number;
      type: string;
      url: string;
      title: string;
      attached: boolean;
    }
    function attach(target: Debuggee, version: string): Promise<void>;
    function detach(target: Debuggee): Promise<void>;
    function sendCommand(target: Debuggee, method: string, params?: object): Promise<unknown>;
    function getTargets(): Promise<TargetInfo[]>;
    const onEvent: { addListener(listener: (source: Debuggee, method: string, params?: object) => void): void };
    const onDetach: { addListener(listener: (source: Debuggee, reason: string) => void): void };
  }
  export { _debugger as debugger };
  export namespace tabs {
    interface Tab {
      id?: number;
      windowId: number;
      openerTabId?: number;
      url?: string;
      pendingUrl?: string;
      title?: string;
      active: boolean;
      groupId: number;
      /** The page's area in CSS pixels, whatever size override the tab has. A tab behind another keeps a stale figure. */
      width?: number;
      height?: number;
    }
    function create(properties: { windowId?: number; url?: string; active?: boolean; openerTabId?: number }): Promise<Tab>;
    function get(tabId: number): Promise<Tab>;
    function query(query: { windowId?: number; active?: boolean }): Promise<Tab[]>;
    function remove(tabId: number): Promise<void>;
    function update(tabId: number, properties: { active?: boolean; autoDiscardable?: boolean }): Promise<Tab>;
    function reload(tabId: number): Promise<void>;
    function group(options: { tabIds: number[]; groupId?: number; createProperties?: { windowId?: number } }): Promise<number>;
    const onCreated: { addListener(listener: (tab: Tab) => void): void };
    const onUpdated: { addListener(listener: (tabId: number, change: { url?: string; title?: string; groupId?: number }, tab: Tab) => void): void };
    const onAttached: { addListener(listener: (tabId: number, info: { newWindowId: number }) => void): void };
    const onDetached: { addListener(listener: (tabId: number, info: { oldWindowId: number }) => void): void };
    const onRemoved: { addListener(listener: (tabId: number) => void): void };
    const onActivated: { addListener(listener: (active: { tabId: number; windowId: number }) => void): void };
  }
  export namespace alarms {
    interface Alarm {
      name: string;
    }
    function create(name: string, info: { periodInMinutes: number }): Promise<void>;
    function get(name: string): Promise<Alarm | undefined>;
    const onAlarm: { addListener(listener: (alarm: Alarm) => void): void };
  }
  export namespace tabGroups {
    function update(groupId: number, properties: { title?: string; color?: string; collapsed?: boolean }): Promise<unknown>;
  }
  export namespace windows {
    interface Window {
      id?: number;
      /** Whether the window is the one the person is working in (the one with the keyboard's focus). */
      focused?: boolean;
      /** `minimized` when the window is hidden in the dock: Chrome then draws none of its pages. */
      state?: "normal" | "minimized" | "maximized" | "fullscreen";
      tabs?: tabs.Tab[];
      left?: number;
      top?: number;
      width?: number;
      height?: number;
    }
    function create(properties: {
      url?: string;
      focused?: boolean;
      type?: "normal" | "popup";
      left?: number;
      top?: number;
      width?: number;
      height?: number;
    }): Promise<Window>;
    function get(windowId: number): Promise<Window>;
    function getLastFocused(): Promise<Window>;
    function remove(windowId: number): Promise<void>;
    const onFocusChanged: { addListener(listener: (windowId: number) => void): void };
    /** Absent before Chrome 86; the fit then waits for the next call. */
    const onBoundsChanged: { addListener(listener: (window: Window) => void): void } | undefined;
    function update(windowId: number, properties: { focused?: boolean; state?: "normal" }): Promise<Window>;
    const onRemoved: { addListener(listener: (windowId: number) => void): void };
  }
  export namespace system {
    namespace display {
      interface DisplayInfo {
        workArea: { left: number; top: number; width: number; height: number };
      }
      function getInfo(): Promise<DisplayInfo[]>;
    }
  }
  export namespace declarativeNetRequest {
    interface Rule {
      id: number;
      priority: number;
      action: { type: "block" | "allow" };
      condition: { tabIds?: number[]; resourceTypes?: ("main_frame" | "sub_frame")[]; regexFilter?: string; isUrlFilterCaseSensitive?: boolean };
    }
    function updateSessionRules(update: { removeRuleIds?: number[]; addRules?: Rule[] }): Promise<void>;
    function getSessionRules(): Promise<Rule[]>;
  }
  export namespace storage {
    const session: { get(keys: string[]): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
    const local: {
      get(keys: string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string[]): Promise<void>;
    };
    const onChanged: { addListener(listener: (changes: Record<string, { newValue?: unknown; oldValue?: unknown }>, area: string) => void): void };
  }
}
