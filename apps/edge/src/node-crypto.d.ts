// The part of `node:crypto` the Worker uses (`files/uploads.ts`): Workers provide an incremental hash with `nodejs_compat`, and this project holds no Node types.
declare module "node:crypto" {
  interface Hash {
    update(data: Uint8Array): Hash;
    digest(): Uint8Array;
  }
  export function createHash(algorithm: "sha256"): Hash;
}
