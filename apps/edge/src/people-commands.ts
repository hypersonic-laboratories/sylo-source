// The person's contacts as `sylo people` reaches them (docs/specs/commands/v1.md, rules 279 to 282), in any work the person asked for. Account ids stay here: a command
// is given the id of the person's own record of a contact, and never the label, the birthday or the picture that record holds. What `items` reads is another person's words:
// the work is marked with it before a word is handed over, so nothing of what follows is kept in a diagnostic trace.
import type { Contact, ContactItem, ContactRefusal, People, TakenBack } from "@sylo/cli/context";
import type { ContactLine } from "./history.ts";
import type { PeersDesk } from "./peers.ts";
import type { KeptItem } from "./peers-cards.ts";
import type { KeepRefusal } from "./peers-outbox.ts";
import { decoded } from "./peers-records.ts";

export interface PeopleHost {
  /** The people desk of this account's own object; none for a dev user's. */
  desk(): Pick<PeersDesk, "outbox" | "cards" | "sends" | "changed"> | undefined;
  /** The person's own records of their contacts; undefined while they can't be read. */
  contacts(): Promise<readonly ContactLine[] | undefined>;
  /** The title of a page of their Mepedia that is still there. */
  pageTitle(id: string): Promise<string | undefined>;
  /** The `seq` of the main chat's newest message. */
  newestSeq(): Promise<number>;
  /** Whether this work has outside content in view or began from it (the commands spec, rule 280). One that throws counts as yes. */
  asksFirst(): boolean;
  /** This work is about to be handed `rows` items of contacts. */
  reads(rows: number): void;
}

/** The part of a work's context that holds its contacts; nothing where this object has no account. */
export function peopleFor(host: PeopleHost): { readonly people?: People } {
  const desk = host.desk();
  if (desk === undefined) {
    return {};
  }
  const accountOf = async (record: string): Promise<string | undefined> => (await host.contacts())?.find((each) => each.record === record)?.account;
  return {
    people: {
      sends: () => desk.sends(),
      contacts: async () => {
        const held = await host.contacts();
        return held === undefined ? undefined : Promise.all(held.map((line) => contactOf(line, desk.changed(decoded(line.account)), host)));
      },
      asksFirst: () => {
        try {
          return host.asksFirst();
        } catch {
          return true;
        }
      },
      refuses: async ({ kind, contact, text }) => {
        const account = await accountOf(contact);
        const refused = account === undefined ? "no_contact" : await desk.outbox.refuses({ kind, to: decoded(account), text });
        return refused === undefined ? undefined : refusalOf(refused);
      },
      keep: async ({ kind, contact, text }) => {
        const account = await accountOf(contact);
        if (account === undefined) {
          return { ok: false, code: "no_contact" };
        }
        const kept = await desk.outbox.keep({ kind, to: decoded(account), text, after: await host.newestSeq() });
        return kept.ok ? { ok: true, id: kept.record } : { ok: false, code: refusalOf(kept.code) };
      },
      items: async ({ contact, open, sent }) => {
        const held = await host.contacts();
        const account = contact === undefined ? undefined : held?.find((each) => each.record === contact)?.account;
        if (held === undefined || (contact !== undefined && account === undefined)) {
          return undefined;
        }
        const items = desk.cards.items({ ...(account === undefined ? {} : { account }), open, sent });
        if (items === undefined) {
          return undefined;
        }
        host.reads(items.length);
        return items.map((item) => namedItem(item, held));
      },
      takeBack: (id) => takenBack(id, desk, host),
    },
  };
}

async function contactOf(line: ContactLine, changed: boolean, host: PeopleHost): Promise<Contact> {
  const title = line.page === undefined ? undefined : await host.pageTitle(line.page);
  return {
    id: line.record,
    ...(line.name === undefined ? {} : { name: line.name }),
    ...(title === undefined ? {} : { page: title }),
    ...(changed ? { changed } : {}),
  };
}

const refusalOf = (code: KeepRefusal): ContactRefusal => (code === "malformed_item_body" ? "malformed_text" : code);

function namedItem({ account, ...item }: KeptItem, held: readonly ContactLine[]): ContactItem {
  const name = held.find((each) => each.account === account)?.name;
  return { ...item, ...(name === undefined ? {} : { name }) };
}

async function takenBack(id: string, desk: Pick<PeersDesk, "outbox">, host: PeopleHost): Promise<TakenBack> {
  const taken = await desk.outbox.withdraw(id);
  if (!taken.ok) {
    return taken;
  }
  // It is taken back already: a list that can't be read now costs the answer the name alone.
  const name = (await host.contacts())?.find((each) => each.account === taken.account)?.name;
  return { ok: true, left: taken.left, ...(name === undefined ? {} : { name }) };
}
