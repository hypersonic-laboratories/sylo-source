// What the command line and the edge agree on for custom connectors (connectors spec, "Custom connectors"): the edge implements it, `sylo app` calls it.
// A server's own text (titles, descriptions, answers) is outside content in every member below.
export type CustomRefusal =
  | "invalid_flag_value"
  | "not_mcp"
  | "limit_reached"
  | "unavailable"
  | "not_available"
  | "not_allowed"
  | "not_found"
  | "internal_error";

export interface CustomProposal {
  readonly proposalId: string;
  readonly title: string;
  readonly endpointHost: string;
  readonly authHost?: string;
  readonly tools: number;
  readonly toolNames: readonly string[];
  readonly expires: number;
}

export interface CustomServerView {
  /** `x-` and the slug: the connector id tools are named by. */
  readonly server: string;
  readonly title: string;
  readonly host: string;
  readonly tools: number;
  readonly accounts: readonly { readonly connection: string; readonly label: string; readonly level: "read" | "act"; readonly lapsed: boolean }[];
}

export interface CustomToolView {
  /** `x-quoll.publish_world`. */
  readonly name: string;
  readonly class: "read" | "act";
  readonly summary: string;
}

export type CustomResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly code: CustomRefusal };

export interface CustomPort {
  /** Probes the URL and keeps a proposal; connects nothing. */
  propose(
    input: { readonly url: string; readonly source?: string; readonly forTask?: string; readonly by: "person" | "sylo" },
    signal: CallSignal,
  ): Promise<CustomResult<{ readonly proposal: CustomProposal }>>;
  servers(): readonly CustomServerView[];
  search(query: string | undefined, refresh: boolean, signal: CallSignal): Promise<CustomResult<{ readonly tools: readonly CustomToolView[] }>>;
  help(name: string, signal: CallSignal): Promise<CustomResult<{ readonly description: string; readonly schema: string; readonly class: "read" | "act" }>>;
  /**
   * Calls one tool of the snapshot (rule 112's three messages), through the account `connection` names, else the server's first that serves the tool's class.
   * `act` on a `read` connection is `not_allowed`; a name not in the snapshot is `internal_error` with nothing sent; a connection not of the server `not_found`.
   */
  call(
    name: string,
    args: Readonly<Record<string, unknown>>,
    signal: CallSignal,
    connection?: string,
  ): Promise<CustomResult<{ readonly text: string; readonly truncated: boolean }>>;
  /** Removes the one connection of a server that `connection` names, else every connection of it (no card). */
  remove(server: string, signal: CallSignal, connection?: string): Promise<CustomResult<Record<never, never>>>;
}

/** What a run's signal offers a port; a real `AbortSignal` is one (this package has no DOM or Node types to name it by). */
export interface CallSignal {
  readonly aborted: boolean;
  throwIfAborted(): void;
}
