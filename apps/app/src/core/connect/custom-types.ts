// What a person's custom servers look like once their records are read: the shape ./custom-accounts makes and the Settings screens show (features/settings/custom).

/** What the person lets a connection do: read what the server offers, or also use the tools that change things. */
export type CustomLevel = "read" | "act";

/** What a new connection may do until the person lowers it with the switch on the server's page. */
export const DEFAULT_LEVEL: CustomLevel = "act";

export type CustomAccount = {
  /** The connection's record id. */
  id: string;
  label: string;
  level: CustomLevel;
  lapsed: boolean;
  connectedAt: number;
  /** The record's generation: the version a change of its level is made from. */
  generation: number;
};

export type CustomTool = {
  /** The server's own name for the tool. */
  name: string;
  /** The server's words, one line of them: outside text. */
  description: string;
  class: CustomLevel;
  mark?: "new" | "changed";
};

/** A server and everything the device holds about it. */
export type CustomServer = {
  /** `x-` and the slug: the connector id tools are named by. */
  server: string;
  title: string;
  /** The endpoint's host: what the person recognises it by. */
  host: string;
  /** The host the person signs in at, when it isn't the endpoint's. */
  authHost?: string;
  runs: "sylo" | "computer" | "this-computer";
  added: { by: "person" | "sylo"; at: number; source?: string };
  accounts: readonly CustomAccount[];
  tools: readonly CustomTool[];
  /** The server answered the last time your Sylo asked; false shows the tools from the snapshot with a line saying so. */
  reachable: boolean;
  /** Slice with packages: the package, version and when it was published. */
  pkg?: { name: string; version: string; published: number };
};
