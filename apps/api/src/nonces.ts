import type pg from "pg";

/** Whose nonces a row holds: service requests (rule 15), a user's request proofs (rule 86), or a dev user's sign-ins. */
export type NonceKind = "service" | "proof" | "dev";

/** A nonce is kept this long after the time it came with: twice the 60 s either way a time may be off, so a copy is stale once it's forgotten. */
export const NONCE_KEEP_MS = 120_000;

/**
 * Remembers a nonce, or says it was accepted before. The insert that conflicts on a repeat is the check, so replicas that receive two copies
 * at once accept exactly one (rules 15 and 86: "one atomic insert into a store every replica of the backend shares").
 */
export async function acceptNonce(db: Pick<pg.Pool, "query">, kind: NonceKind, owner: string, nonce: Uint8Array, time: number): Promise<boolean> {
  const { rowCount } = await db.query("INSERT INTO api.nonces (kind, owner, nonce, expires) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING", [
    kind,
    owner,
    nonce,
    time + NONCE_KEEP_MS,
  ]);
  return rowCount === 1;
}

/** Whether a nonce was accepted already: read before a costly check, which the insert of `acceptNonce` still decides after. */
export async function seenNonce(db: Pick<pg.Pool, "query">, kind: NonceKind, owner: string, nonce: Uint8Array): Promise<boolean> {
  const { rowCount } = await db.query("SELECT 1 FROM api.nonces WHERE kind = $1 AND owner = $2 AND nonce = $3", [kind, owner, nonce]);
  return rowCount === 1;
}

/** Forgets the nonces whose time is refused anyway: past `expires`, a copy is more than 60 s stale. */
export async function sweepNonces(db: Pick<pg.Pool, "query">, now: number): Promise<number> {
  const { rowCount } = await db.query("DELETE FROM api.nonces WHERE expires < $1", [now]);
  return rowCount ?? 0;
}
