// What a real sign-in card shows, from the vault core's card: the one mapping the screen and its tests share.
import { t } from "@lingui/core/macro";
import type { SigninCard } from "../../../../core/vault/signin-core";
import { maskAccount } from "../../../vault/mask";

import { signInNoCheck } from "./device-words";
import { signInLook } from "./signin-look";
import type { SignInItem, SignInSource } from "./signin-source";

const problems = (): Record<NonNullable<SigninCard["problem"]>, string | undefined> => ({
  // only "Fill the emailed code" has none to ask with, and only while the connection is down: an answer or a "Not now" is kept and sent
  offline: t`You’re offline. Try again once you’re back.`,
  // you closed the check yourself: nothing to say
  cancelled: undefined,
  // said by signInNoCheck, which names this device
  no_check: undefined,
  seal: t`That couldn’t be sent. Try again, or sign in yourself.`,
  text: t`That can’t be sent as it is. Check what you typed.`,
  gone: t`That login isn’t in your Vault anymore.`,
  expired: t`This sign-in ran out.`,
  closed: t`This sign-in isn’t waiting anymore.`,
  allow: t`That login couldn’t be allowed here. Try again, or sign in yourself.`,
  mail: t`Your mail can’t be looked in for this one. Type the code instead.`,
  stale: t`Your choice ran out while you were away. Choose again.`,
});

/** The same for a link: there is nothing to type, so the way on is to sign in yourself. */
const LINK_MAIL_PROBLEM = () => t`Your mail can’t be looked in for this one. Sign in yourself.`;

/** A login or code as the card names it: what you call it, its account masked, and the host it was saved for when that is another page of the site. */
function itemOf(item: { id: string; username?: string; site: string; title?: string }, savedFor?: string): SignInItem {
  return {
    id: item.id,
    account: maskAccount(item.username ?? item.site),
    ...(item.title === undefined ? {} : { title: item.title }),
    ...(savedFor === undefined ? {} : { savedFor }),
  };
}

/** What a real browser task's card shows, as the vault's core holds it (core/vault/signin-core.ts): everything but the answers. */
export function liveFacts(
  card: SigninCard | undefined,
): Omit<SignInSource, "useSaved" | "chooseInstead" | "fillSeed" | "askMail" | "allowAndUse" | "submit" | "keep" | "decline"> {
  const look = signInLook(card);
  const problem =
    card?.problem === undefined
      ? undefined
      : card.link === true && card.problem === "mail"
        ? LINK_MAIL_PROBLEM()
        : card.problem === "no_check"
          ? signInNoCheck()
          : problems()[card.problem];
  const allow = card?.offers.allow;
  const as = card?.byItselfAs;
  return {
    ...(as === undefined
      ? {}
      : {
          used: {
            id: as.id,
            ...(as.username === undefined ? {} : { account: maskAccount(as.username) }),
            others: as.choices.map((each) => itemOf(each, each.savedFor)),
          },
        }),
    saved: (card?.offers.saved ?? []).map((login) => itemOf(login, card?.offers.asks?.[login.id])),
    seeds: (card?.offers.seeds ?? []).map((seed) => itemOf({ ...seed, username: seed.username ?? seed.issuer }, card?.offers.asks?.[seed.id])),
    ...(card?.offers.mail ? { mail: card.mail ?? "ready" } : {}),
    ...(allow === undefined
      ? {}
      : {
          allow: {
            kind: allow.items[0]?.kind === "otp" ? "code" : "login",
            items: allow.items.map((item) => itemOf(item, item.savedFor)),
            host: allow.host,
            ...(allow.domain === undefined ? {} : { domain: allow.domain }),
            ...(allow.reason === "site" ? { reason: "site" as const } : {}),
          },
        }),
    ...(card?.parts === undefined ? {} : { parts: card.parts }),
    ...(card?.link === true ? { link: true as const } : {}),
    ...(card?.offers.savedWithheld === undefined ? {} : { withheld: card.offers.savedWithheld }),
    field: card?.field ?? "password",
    username: card?.username ?? true,
    form: card?.offers.form ?? false,
    ...(card?.where === undefined ? {} : { where: card.where }),
    ...(card?.offers.refused === undefined ? {} : { refused: card.offers.refused }),
    phase: look.phase,
    ...(look.pressed === undefined ? {} : { pressed: look.pressed }),
    ...(look.declined === true ? { declined: true } : {}),
    ...(problem === undefined ? {} : { problem }),
    ...(card?.offline === true ? { offline: true } : {}),
  };
}
