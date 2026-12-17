// What the tests use of the frozen wire contract (protocol-9668f81.mjs): the codec and API schemas of the commit production's Apple build 64 was made
// from, exactly as they shipped. Typed loosely on purpose: the tests check frames as the wire carries them, not through this commit's types.

/** A frame as the wire carries it, less its `v` envelope member. */
export interface Frame {
  readonly type: string;
  readonly [member: string]: unknown;
}

export type Decoded = { readonly ok: true; readonly frame: Frame } | { readonly ok: false; readonly code: string };

export const PROTOCOL_MAJOR: number;
/** The minor the shipped client's `hello` names. */
export const PROTOCOL_MINOR: number;
export const PROTOCOL_VERSION: string;
export const clientFrameTypes: readonly string[];
export const serverFrameTypes: readonly string[];
/** Every capability the build has code for; its `hello` names them, less the ones a device or an environment decides. */
export const ADVERTISED_CAPS: readonly string[];
export function decodeClientFrame(message: string | Uint8Array): Decoded;
export function decodeServerFrame(message: string | Uint8Array): Decoded;
export function encodeClientFrame(frame: Frame): string;
export function encodeServerFrame(frame: Frame, minor?: number): string;

/** The shipped client's view of the backend API: `api` holds the routes table and every schema, `auth` the sign-in schemas and paths. */
export interface Schema {
  safeParse(value: unknown): {
    readonly success: boolean;
    readonly error?: { readonly issues: readonly { readonly code: string; readonly path: readonly (string | number)[] }[] };
  };
}
export interface Route {
  readonly method: string;
  readonly path: string;
  readonly [member: string]: unknown;
}
export const api: { readonly API_MINOR: number; readonly routes: readonly Route[]; readonly [name: string]: unknown };
export const auth: { readonly authPaths: { readonly [name: string]: string }; readonly [name: string]: unknown };
/** The billing routes as the shipped client knows them: their paths, bodies and answers, and the refusals after which it finishes an Apple transaction. */
export const billing: {
  readonly billingPaths: { readonly [name: string]: string };
  readonly billingErrorStatuses: { readonly [code: string]: number };
  readonly APPLE_FINAL_REFUSALS: readonly string[];
  readonly APPLE_PRODUCT_SUFFIXES: { readonly [offer: string]: string };
  readonly APPLE_TRANSACTION_LIMIT: number;
  readonly [name: string]: unknown;
};

/** zod's `toJSONSchema` (as `toJsonSchema`) bundled with the frozen schemas, for comparing a frozen request body with the current one. */
export interface JsonSchema {
  readonly type?: string;
  readonly properties?: { readonly [name: string]: JsonSchema };
  readonly required?: readonly string[];
  readonly additionalProperties?: unknown;
}
export function toJsonSchema(schema: unknown, options?: { readonly unrepresentable?: "throw" | "any"; readonly io?: "input" | "output" }): JsonSchema;
