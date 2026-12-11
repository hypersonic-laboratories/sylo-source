// Real answers of the app tools, sanitised: the mapper vectors take each in place of the answer written from its tool's schema
// (app-answers.fixture.ts). Written by `pnpm composio record --write` (docs/ops/composio.md), never by hand.

/** A tool's real answer, recorded on the day `on` at its connector's pinned toolkit version. */
export interface RealAnswer {
  readonly tool: string;
  readonly version: string;
  readonly recorded: "real";
  readonly on: string;
  readonly args?: Readonly<Record<string, string | number | boolean>>;
  readonly data: unknown;
}

export const REAL_ANSWERS: readonly RealAnswer[] = [];
