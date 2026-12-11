/**
 * The icons ideas wear. Ideas reuse the Feed's clay topic pictures (ui/topic-icons.ts): an idea names a key, and a key a client has no picture for
 * draws `spark`. Where an idea wants a picture the set does not have yet, it wears the closest one that exists, and the new picture is listed here
 * for the art step: the key it will have, what it stands for, and what stands in for it until it is drawn.
 */
import type { TopicIconKey } from "../../ui/topic-icons";

export type ProposedIcon = { key: string; stands: string; standIn: TopicIconKey };

/** The 16 pictures ideas ask for. They would be new keys of `feedTopicIcons`; until then each idea names its stand-in. */
export const PROPOSED_ICONS: readonly ProposedIcon[] = [
  { key: "mail", stands: "a reply or a letter to answer", standIn: "newspaper" },
  { key: "inbox", stands: "your inbox, and what is waiting in it", standIn: "newspaper" },
  { key: "receipt", stands: "a receipt, a refund, a charge to look at", standIn: "coin" },
  { key: "subscription", stands: "a charge that repeats (arrows round a card)", standIn: "coin" },
  { key: "package", stands: "an order, a delivery, a return", standIn: "shop" },
  { key: "tax", stands: "tax, forms, anything official with a number", standIn: "bank" },
  { key: "document", stands: "a document to write or read", standIn: "books" },
  { key: "contract", stands: "a contract or terms to check", standIn: "law" },
  { key: "reminder", stands: "a reminder (a bell)", standIn: "calendar" },
  { key: "checklist", stands: "a list of steps", standIn: "work" },
  { key: "gift", stands: "a gift or a birthday", standIn: "heart" },
  { key: "suitcase", stands: "packing and trips (`travel` is a suitcase already, but it says travel news)", standIn: "travel" },
  { key: "people", stands: "people, a plan together (a handshake)", standIn: "family" },
  { key: "price-tag", stands: "a price to watch or beat", standIn: "deal" },
  { key: "savings", stands: "putting money aside (a piggy bank)", standIn: "money" },
  { key: "search", stands: "looking something up for you", standIn: "spark" },
];
