// How the start reads the edge's health check. The edge judges its whole configuration there alone: a misconfigured Worker fails closed request by
// request and never stops on its own, so a 503 naming a code is a refusal that ends the start, and anything else is a Worker still loading. A
// healthy answer may carry warnings (`sylo-warnings`): what runs on a default because a setting couldn't be read, said and gone past.

/** One of the edge's misconfiguration codes (apps/edge/src/main.ts, `misconfiguration`): a lower-case word with underscores, nothing of a person's. */
const CODE = /^[a-z][a-z0-9_]{0,63}$/;

/** What the start prints for each warning the edge's health may carry, by its content-free code, naming the person's own variable. */
const WARNINGS: Readonly<Record<string, string>> = {
  spend_day_unreadable:
    "SYLO_DAY_LIMIT_USD could not be read. The default of 20 dollars a day per account is in use. Use a plain number such as 5 or 12.50, or the exact word off for no ceiling.",
};

/** The warnings a healthy answer's `sylo-warnings` header names, as lines for the container's output; never a value, only what its codes say. */
export function edgeWarnings(header: string | null | undefined): string[] {
  const codes = (header ?? "")
    .split(",")
    .map((code) => code.trim())
    .filter((code) => CODE.test(code));
  return codes.map((code) => `Warning: ${WARNINGS[code] ?? `the edge reports ${code}.`}`);
}

/** `true` once the edge is healthy, `false` while it may still be loading, or the code its health check refuses the configuration with. */
export function edgeReadiness(answer: { readonly status: number; readonly body: string } | undefined): boolean | string {
  if (answer === undefined) {
    return false;
  }
  if (answer.status === 200) {
    return true;
  }
  const code = answer.body.trim();
  return answer.status === 503 && CODE.test(code) ? code : false;
}
