// The ids of the tasks each chat turn started and steered, kept at the one door a turn's task starts and steers pass (`Sylo.#carryingOutside`), so the start door
// never judges a start the same turn made as a duplicate of its own earlier one (`StartGuard`).

/** The most turns remembered; a turn settles within minutes, so the oldest go first. */
const KEPT = 64;

function remember(ids: Map<string, Set<string>>, turnId: string, task: string): void {
  const held = ids.get(turnId) ?? new Set<string>();
  held.add(task);
  ids.delete(turnId);
  ids.set(turnId, held);
  if (ids.size > KEPT) {
    const oldest = ids.keys().next().value;
    if (oldest !== undefined) {
      ids.delete(oldest);
    }
  }
}

export class TurnStarts {
  readonly #startedIds = new Map<string, Set<string>>();
  readonly #steeredIds = new Map<string, Set<string>>();

  /** A steer of the turn's reached a task. */
  steered(turnId: string, task: string): void {
    remember(this.#steeredIds, turnId, task);
  }

  /** A task the turn started is going: its id is kept so a start of the same turn is never judged a duplicate of it. */
  started(turnId: string, task: string): void {
    remember(this.#startedIds, turnId, task);
  }

  /** The ids of the tasks the turn started. */
  startedBy(turnId: string): ReadonlySet<string> {
    return this.#startedIds.get(turnId) ?? new Set();
  }

  /** The ids of the tasks the turn steered with a steer that reached them. */
  steeredBy(turnId: string): ReadonlySet<string> {
    return this.#steeredIds.get(turnId) ?? new Set();
  }
}
