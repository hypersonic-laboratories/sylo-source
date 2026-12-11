// The providers whose zero data retention is written in a contract, not a request flag. OpenRouter takes `zdr: true` on a request; a provider called directly has
// no such field, so the check for its model is this pinned list: `uncensoredConfig` builds no config for a pair that is not on it, and `postChatRequest` looks
// again before the call leaves. An entry is added only in the pull request that records the provider's written commitment (zero retention for API traffic, a
// data processing agreement and its sub-processors, and an acceptable use that allows the product), with the document named in `reference`.
//
// NO ENTRY YET: OpenUncensored's letter has not arrived. With the list empty Uncensored is `notHere` everywhere, and an environment variable alone cannot switch it on.

export interface ZdrContract {
  readonly provider: "openuncensored";
  readonly model: string;
  /** The date the provider's commitment was signed, as `YYYY-MM-DD`. */
  readonly signedOn: string;
  /** Where the signed document is kept (a path or a ticket), never its text. */
  readonly reference: string;
}

export const ZDR_CONTRACTS: readonly ZdrContract[] = Object.freeze([]);

/** The contract that covers `model` at `provider`, or undefined: no entry, no call. */
export function contractFor(provider: ZdrContract["provider"], model: string): ZdrContract | undefined {
  return ZDR_CONTRACTS.find((contract) => contract.provider === provider && contract.model === model);
}
