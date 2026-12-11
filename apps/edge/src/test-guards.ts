// Guards for tests that stand in for the ledger's: a run's guard and the person's own are branded types (`model/spend.ts`), made in production only by the ledger
// (`AccountSpend.booker` and `as`), so a test that fakes one says so here, in one place, rather than casting at each use.
import type { PersonGuard, RunGuard, SpendGuard } from "./model/spend.ts";

/** A guard that allows everything and books through `record`, as a run's guard. */
export function testRunGuard(record: (usd: number, calls?: number) => void = () => undefined): RunGuard {
  return { allows: () => true, record } as SpendGuard as RunGuard;
}

/** A guard that allows everything and books through `record`, as the person's own. */
export function testPersonGuard(record: (usd: number, calls?: number) => void = () => undefined): PersonGuard {
  return { allows: () => true, record } as SpendGuard as PersonGuard;
}
