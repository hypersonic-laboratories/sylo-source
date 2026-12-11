/**
 * Dev states for the vault request dock (/chat?state=vault-…): the designed card on requests shaped as your Sylo's real ones, from a
 * pretend chat put in the live one's place. Open takes you to the Vault's own form (the sample story's logins and cards are the ones an
 * edit finds); saving there answers the pretend chat, which settles the card a moment later.
 *
 *   vault-login (save a netflix.com login) · vault-login-edit (update torontohydro.com's) · vault-card (add a card, nickname Groceries) ·
 *   vault-card-edit (update the card called Travel) · vault-level (change to Conservative)
 *   vault-details (name, dob and ktn, the birthday and the KTN not kept yet) · vault-details-empty (the same, nothing kept) · vault-details-all (all nine)
 *   vault-login-google (Google, Continue with Google, On its own: the form opens by itself with those picked) ·
 *   vault-login-blank · vault-card-blank: the request comes a moment after the screen is up, as when the person has just asked, and the form opens
 *   by itself with every field empty.
 */
import type { VaultRequestFrame } from "@sylo/protocol/client/vault-requests";

import { useDetails } from "../../settings/details/store";
import type { VaultRequestChat } from "../vault/source";
import { useStandInVaultRequestChat } from "../vault/source";
import type { DevContext, DevStates, LabRoute } from "./types";

type Ask = VaultRequestFrame["ask"];

const MINUTES_5 = 5 * 60_000;

/** A chat that holds requests as your Sylo's session does, and settles one a moment after it is answered. */
class PretendVaultChat {
  readonly takesVaultRequests = true;
  readonly autonomy = { state: "set", level: "proactive", ops: new Map() } as const;
  readonly #open = new Map<string, VaultRequestFrame>();
  readonly #requestListeners = new Set<(event: { readonly kind: "vault_request"; readonly request: VaultRequestFrame }) => void>();
  readonly #listeners = new Set<() => void>();

  get vaultRequests(): ReadonlyMap<string, VaultRequestFrame> {
    return this.#open;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly onVaultRequests = (listener: (event: { readonly kind: "vault_request"; readonly request: VaultRequestFrame }) => void): (() => void) => {
    this.#requestListeners.add(listener);
    return () => this.#requestListeners.delete(listener);
  };

  answerVaultRequest = (requestId: string, outcome: "done" | "declined" | "unable"): boolean => {
    // a device that can't confirm with a passkey, and no other: the request ends unanswered
    setTimeout(() => this.#end(requestId, outcome === "unable" ? "closed" : outcome), 900);
    return true;
  };

  /** The make's yes: the check, then `done`, as `ChatStore.grantLogins` ends it. */
  grantLogins = async (
    requestId: string,
    confirm: () => Promise<"ok" | "unable" | "failed" | "cancelled">,
  ): Promise<"done" | "unable" | "failed" | "cancelled"> => {
    const checked = await confirm();
    if (checked === "ok") this.answerVaultRequest(requestId, "done");
    return checked === "ok" ? "done" : checked;
  };

  open(ask: Ask, requestId = "dev-vault-request"): void {
    this.#tell({ type: "vault_request", requestId, state: "open", ask, expires: Date.now() + MINUTES_5 });
  }

  #end(requestId: string, state: "done" | "declined" | "closed"): void {
    const known = this.#open.get(requestId);
    if (known) this.#tell({ ...known, state });
  }

  #tell(request: VaultRequestFrame): void {
    if (request.state === "open") this.#open.set(request.requestId, request);
    else this.#open.delete(request.requestId);
    for (const listener of this.#requestListeners) listener({ kind: "vault_request", request });
    for (const listener of this.#listeners) listener();
  }
}

/** The details book a state stands up: the sample's, the sample's less the birthday and the Known Traveler Number, or nothing kept. */
function standBook(book: "sample" | "partial" | "empty"): void {
  const details = useDetails.getState();
  details.setDev(book === "empty" ? "empty" : "list");
  void details.load();
  if (book === "partial") useDetails.setState((now) => ({ details: now.details.filter((d) => d.type !== "birthday" && d.label !== "Known Traveler Number") }));
}

const standIn =
  (ask: Ask, arrives = false, book?: "sample" | "partial" | "empty") =>
  (_ctx: DevContext) => {
    if (book !== undefined) standBook(book);
    const chat = new PretendVaultChat();
    // the pretend chat has the few members the dock reads, not a whole store
    useStandInVaultRequestChat.setState({ chat: chat as unknown as VaultRequestChat });
    // one that arrives is heard by the dock, which opens its form at once; one already there sits as its card
    if (arrives) setTimeout(() => chat.open(ask), 1500);
    else chat.open(ask);
  };

export const DEV: DevStates = {
  "vault-login": standIn({ what: "login", op: "add", site: "netflix.com", username: "ana@example.com" }),
  "vault-make": standIn({ what: "login", op: "make", site: "example.com", username: "ana@example.com" }),
  "vault-login-edit": standIn({ what: "login", op: "edit", site: "torontohydro.com" }),
  "vault-card": standIn({ what: "card", op: "add", name: "Groceries" }),
  "vault-card-edit": standIn({ what: "card", op: "edit", name: "Travel" }),
  "vault-level": standIn({ what: "autonomy", level: "conservative" }),
  "vault-details": standIn({ what: "details", fields: ["name", "dob", "ktn"] }, false, "partial"),
  "vault-details-empty": standIn({ what: "details", fields: ["name", "dob", "ktn"] }, false, "empty"),
  "vault-details-all": standIn(
    { what: "details", fields: ["name", "dob", "gender", "ktn", "redress", "passport", "phone", "email", "address"] },
    false,
    "sample",
  ),
  "vault-login-google": standIn({ what: "login", op: "add", site: "google.com", method: "social", provider: "Google", fills: "own" }, true),
  "vault-login-blank": standIn({ what: "login", op: "add" }, true),
  "vault-card-blank": standIn({ what: "card", op: "add" }, true),
};

export const LAB: LabRoute[] = [
  { href: "/chat?state=vault-login", label: "Vault request · save a netflix.com login" },
  { href: "/chat?state=vault-make", label: "Vault request · your Sylo is making an account, confirm it" },
  { href: "/chat?state=vault-login-edit", label: "Vault request · update a login the Vault holds" },
  { href: "/chat?state=vault-card", label: "Vault request · add a card, nickname prefilled" },
  { href: "/chat?state=vault-card-edit", label: "Vault request · update the card called Travel" },
  { href: "/chat?state=vault-level", label: "Vault request · change the level to Conservative" },
  { href: "/chat?state=vault-details", label: "Vault request · travel details: legal name, date of birth and Known Traveler Number" },
  { href: "/chat?state=vault-details-empty", label: "Vault request · the same, nothing kept yet" },
  { href: "/chat?state=vault-details-all", label: "Vault request · all nine personal details" },
  { href: "/chat?state=vault-login-google", label: "Vault request · save a Google login, Continue with Google and On its own preselected" },
  { href: "/chat?state=vault-login-blank", label: "Vault request · save a login, the form opens by itself, empty" },
  { href: "/chat?state=vault-card-blank", label: "Vault request · save a card, the form opens by itself, empty" },
];
