/**
 * What the person is doing with the cards on this device: which is open to a reply or to the times of a reminder, the words typed, the act on its way and why the
 * last one didn't go through. Kept here, not in a card's own view, so a list that lets go of a card's view keeps the words. In memory alone.
 */
import { createStore, type StoreApi } from "zustand/vanilla";
import type { ActProblem, ActResult, CardAct } from "@/core/people/requests-client";

export interface CardDoing {
  readonly step: "reply" | "remind" | undefined;
  readonly draft: string;
  readonly busy: CardAct["act"] | undefined;
  readonly problem: ActProblem | undefined;
}

export const RESTING: CardDoing = { step: undefined, draft: "", busy: undefined, problem: undefined };

export interface RequestActsState {
  readonly doing: ReadonlyMap<string, CardDoing>;
  /** Opens a card's reply or its reminder times, or puts them away; the words typed stay either way. */
  step(id: string, step: CardDoing["step"]): void;
  draft(id: string, text: string): void;
  /** Lets go of what was typed on every card but these: a card that is gone takes its reply with it. */
  keep(cards: { has(id: string): boolean }): void;
  /** One act at a time on a card. True once the server took it. */
  act(id: string, act: CardAct): Promise<boolean>;
}

export function createRequestActs(send: (id: string, act: CardAct) => Promise<ActResult>): StoreApi<RequestActsState> {
  return createStore<RequestActsState>()((set, get) => {
    const doing = (id: string) => get().doing.get(id) ?? RESTING;
    const put = (id: string, change: Partial<CardDoing>) => set({ doing: new Map(get().doing).set(id, { ...doing(id), ...change }) });
    return {
      doing: new Map(),
      step: (id, step) => put(id, { step, problem: undefined }),
      draft: (id, draft) => put(id, { draft, problem: undefined }),
      keep: (cards) => {
        const { doing: was } = get();
        const kept = new Map([...was].filter(([id]) => cards.has(id)));
        if (kept.size !== was.size) {
          set({ doing: kept });
        }
      },
      act: async (id, act) => {
        if (doing(id).busy !== undefined || (act.act === "reply" && act.text.trim() === "")) {
          return false;
        }
        put(id, { busy: act.act, problem: undefined });
        const result = await send(id, act).catch((): ActResult => ({ ok: false, code: "unavailable" }));
        if (result.ok) {
          const rest = new Map(get().doing);
          rest.delete(id);
          set({ doing: rest });
        } else if (get().doing.has(id)) {
          // a card that went while its act was out has nothing left to say it on
          put(id, { busy: undefined, problem: result.code });
        }
        return result.ok;
      },
    };
  });
}
