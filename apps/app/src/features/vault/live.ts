/**
 * The Vault's logins and never-fill sites in a signed-in build: the vault on this device (core/vault/vault-core.ts) linked into the
 * Vault's store, so every screen that reads it (the Vault, an item, Settings' counts) shows the real one. Keeping, showing and deleting
 * go to the core: a delete waits out its Undo window here, then deletes on every device. The cards are the card store's (./live-cards.ts).
 * Nothing here holds a password but for the call that shows one.
 *
 *   const unlink = linkVault(core);   // session/SessionBridge.tsx, while the vault is up
 */

import { t } from "@lingui/core/macro";
import { deviceStore } from "@/core/platform/storage";
import { deviceConfirmOf } from "@/core/vault/desktop-confirm";
import { importExport } from "@/core/vault/use-vault";
import type { LoginView, NeverFillView, SeedView, VaultCore, VaultRefusal } from "@/core/vault/vault-core";
import { deletedLine } from "./deleted-line";
import { maskAccount, signInWords, twinOf, withoutWww } from "./format";
import { importInApp } from "./import-where";
import { importWords } from "./import-words";
import { pendingDeletes } from "./pending";
import { type KeepCodeResult, type KeepResult, useVault } from "./store";
import type { VaultCode, VaultLogin } from "./types";

/** A login as the Vault's screens show it: the site, the account masked, when it was saved. */
function viewOf(login: LoginView): VaultLogin {
  return {
    id: login.id,
    kind: "login",
    site: { domain: withoutWww(login.site) },
    account: login.username ? maskAccount(login.username) : (login.title ?? ""),
    ...(login.method ? { method: login.method } : {}),
    ...(login.provider ? { provider: login.provider } : {}),
    hasPassword: login.hasPassword,
    ...(login.fills ? { fills: login.fills } : {}),
    savedAt: login.at,
    find: `${login.site} ${login.username ?? ""} ${login.title ?? ""}`.toLowerCase(),
  };
}

/** An authenticator code as the Vault's screens show it: the site, whose it is (masked), when it was kept. */
function codeOf(seed: SeedView): VaultCode {
  const who = seed.username ?? seed.issuer;
  return {
    id: seed.id,
    kind: "code",
    site: { domain: seed.site },
    account: who === undefined ? (seed.title ?? seed.site) : maskAccount(who),
    ...(seed.title === undefined ? {} : { title: seed.title }),
    ...(seed.login === undefined ? {} : { login: seed.login }),
    savedAt: seed.at,
  };
}

/** What a refused code says, under the field it's about. */
function keepCodeRefusal(code: VaultRefusal, site: string): Extract<KeepCodeResult, { ok: false }> {
  switch (code) {
    case "site":
      return { ok: false, field: "site", message: t`Type the site’s address, like github.com.` };
    case "never_fill":
      return { ok: false, field: "site", message: t`${site} is a site nothing is kept for. You sign in there yourself.` };
    case "key":
      return { ok: false, field: "key", message: t`That isn’t an authenticator key. Scan the site’s QR code, or type the key it shows.` };
    case "unsupported_key":
      return { ok: false, field: "key", message: t`That key counts its codes rather than timing them, which your Vault doesn’t keep yet.` };
    case "text":
      return { ok: false, field: "form", message: t`That name is too long to keep.` };
    case "offline":
      return { ok: false, field: "form", message: t`You’re offline. Try again once you’re back.` };
    default:
      return { ok: false, field: "form", message: t`Your Vault couldn’t keep it. Try again.` };
  }
}

/** What a refused keep says, under the field it's about. */
function keepRefusal(code: VaultRefusal, site: string): KeepResult {
  switch (code) {
    case "site":
      return { ok: false, field: "site", message: t`Type the site’s address, like netflix.com.` };
    case "never_fill":
      return { ok: false, field: "site", message: t`${site} is a site no login is kept for. You sign in there yourself.` };
    case "gone":
      return { ok: false, field: "form", message: t`That login isn’t in your Vault any more.` };
    case "text":
      return { ok: false, field: "password", message: t`That password can’t be kept as it is. Check what you typed.` };
    case "offline":
      return { ok: false, field: "form", message: t`You’re offline. Try again once you’re back.` };
    case "update":
      return { ok: false, field: "form", message: t`Update the app to keep logins in your Vault.` };
    default:
      return { ok: false, field: "form", message: t`Your Vault couldn’t keep it. Try again.` };
  }
}

export function linkVault(core: VaultCore): () => void {
  const sample = useVault.getState();
  // deleted here and waiting out their Undo window: hidden from the screens, still in the vault
  const hidden = new Set<string>();
  // the ids of those, kept on this device: a reload or a relaunch inside the window finishes the delete instead of bringing the login back
  const pending = pendingDeletes("logins", deviceStore());
  let loaded = false;
  // those an earlier run left waiting: finished once the vault is read, never offered Undo
  const leftover = new Set<string>();
  const finishing = new Set<string>();
  // What was mirrored last, so a read that changed nothing (or failed) says only its status: the lists below are made again only from lists the
  // vault gave anew, or when what is hidden changed, and each login is turned into its view once.
  const views = new WeakMap<LoginView, VaultLogin>();
  const viewed = (login: LoginView): VaultLogin => {
    const known = views.get(login);
    if (known !== undefined) return known;
    const made = viewOf(login);
    views.set(login, made);
    return made;
  };
  let mirrored: { logins: readonly LoginView[]; hiddenAt: number; loaded: boolean } | undefined;
  let hiddenAt = 0;
  let sites: readonly NeverFillView[] | undefined;
  let seeds: readonly SeedView[] | undefined;
  const mirror = () => {
    const snapshot = core.getSnapshot();
    const patch: Partial<ReturnType<typeof useVault.getState>> = {
      // until the waiting deletes are read, the logins are still being opened (a deleted one never shows for a moment)
      source: loaded ? snapshot.status : "loading",
    };
    if (mirrored?.logins !== snapshot.logins || mirrored.hiddenAt !== hiddenAt || mirrored.loaded !== loaded) {
      patch.logins = loaded ? snapshot.logins.filter((login) => !hidden.has(login.id)).map(viewed) : [];
      mirrored = { logins: snapshot.logins, hiddenAt, loaded };
    }
    if (sites !== snapshot.neverFill) {
      patch.neverFill = snapshot.neverFill.map(({ id, host }) => ({ id, host }));
      sites = snapshot.neverFill;
    }
    if (seeds !== snapshot.seeds) {
      patch.codes = snapshot.seeds.map(codeOf);
      seeds = snapshot.seeds;
    }
    useVault.setState(patch);
    finishLeftover(snapshot);
  };
  /** A delete left waiting by an earlier run (its Undo window is long gone) goes through now, once the vault is read. */
  const finishLeftover = (snapshot: ReturnType<VaultCore["getSnapshot"]>) => {
    if (!loaded || snapshot.status !== "ready") return;
    for (const id of [...leftover]) {
      if (finishing.has(id)) continue;
      if (snapshot.logins.some((login) => login.id === id)) void finalDelete(id);
      else {
        leftover.delete(id);
        hidden.delete(id);
        hiddenAt += 1;
        pending.drop(id);
      }
    }
  };
  /** The delete itself, on every device; one that didn't go shows the login again. */
  const finalDelete = async (id: string) => {
    finishing.add(id);
    await core.remove(id);
    finishing.delete(id);
    leftover.delete(id);
    hidden.delete(id);
    hiddenAt += 1;
    pending.drop(id);
    mirror();
  };
  void pending.load().then((ids) => {
    for (const id of ids) {
      hidden.add(id);
      leftover.add(id);
    }
    hiddenAt += 1;
    loaded = true;
    mirror();
  });
  const unsubscribe = core.subscribe(mirror);
  useVault.setState({
    undoable: null,
    deviceConfirm: deviceConfirmOf(core),
    keepLogin: async ({ site, account, password, method, provider, authenticator, fills }) => {
      // the site as typed: the login is kept for that origin (matching is exact, rule 181), so www. is only left off when a site is shown,
      // never when it is kept: a site that serves its page on www. is not matched by its bare domain
      const typed = site.trim();
      const username = account.trim();
      const twin = twinOf(core.getSnapshot().logins, typed, username);
      if (twin) {
        const twinSite = withoutWww(twin.site);
        return {
          ok: false,
          field: "account",
          message: username
            ? t`You already have a login on ${twinSite} for ${username}. Open it to change the password.`
            : t`You already have a login on ${twinSite}. Open it to change the password.`,
        };
      }
      // a login holds an account, a password or both (rule 122); the form says which is missing before it asks
      const kept = await core.addLogin(
        { site: typed },
        {
          ...(username ? { username } : {}),
          ...(password ? { password } : {}),
          ...(method ? { method } : {}),
          ...(method === "social" && provider?.trim() ? { provider: provider.trim() } : {}),
        },
        fills,
      );
      if (!kept.ok) return keepRefusal(kept.code, typed);
      const login = viewOf(kept.login);
      const key = authenticator?.trim();
      if (!key) return { ok: true, login };
      // its 2FA authenticator goes with it: kept as the code of this login, the key sealed inside the core
      const code = await core.addSeed({ site: typed }, key, { login: kept.login.id });
      return code.ok ? { ok: true, login } : { ok: true, login, codeProblem: keepCodeRefusal(code.code, typed).message };
    },
    accountOf: (id) => core.getSnapshot().logins.find((login) => login.id === id)?.username,
    setFills: async (id, fills) => {
      const kept = await core.setFills(id, fills);
      if (kept.ok) return { ok: true, login: viewOf(kept.login) };
      const refused = keepRefusal(kept.code, "");
      return { ok: false, message: refused.ok ? t`Your Vault couldn’t keep it. Try again.` : refused.message };
    },
    editLogin: async (id, { site, account, password, method, provider }) => {
      const kept = await core.editLogin(id, {
        ...(site === undefined ? {} : { site }),
        ...(account?.trim() ? { username: account.trim() } : {}),
        ...(password ? { password } : password === null ? { password: null } : {}),
        ...(method === undefined ? {} : { method }),
        ...(provider === undefined ? {} : { provider }),
      });
      return kept.ok ? { ok: true, login: viewOf(kept.login) } : keepRefusal(kept.code, site ?? "");
    },
    revealLogin: async (id, reason) => {
      const shown = await core.reveal(id, reason);
      if (shown.ok) return { ok: true, secret: shown.password };
      if (shown.code === "cancelled") return { ok: false, reason: "cancelled" };
      if (shown.code === "failed") return { ok: false, reason: "failed" };
      if (shown.code === "passcode" || shown.code === "no_check") return { ok: false, reason: "passcode" };
      if (shown.code === "no_password") {
        const held = core.getSnapshot().logins.find((login) => login.id === id);
        return { ok: false, reason: "no_password", signsIn: signInWords(held ? viewOf(held) : { hasPassword: false }) };
      }
      return { ok: false, reason: shown.code === "gone" ? "gone" : "offline" };
    },
    addNeverFill: async (site) => {
      const added = await core.addNeverFill(site);
      if (added.ok) return { ok: true };
      return { ok: false, message: added.code === "site" ? t`Type the site’s address, like mybank.com.` : t`Your Vault couldn’t keep it. Try again.` };
    },
    removeNeverFill: async (id) => {
      await core.remove(id);
    },
    previewCode: (key) => {
      const read = core.previewSeed(key);
      if (!read.ok) return { ok: false, message: keepCodeRefusal(read.code, "").message };
      const { digits, period, issuer, username } = read.labels;
      const whose = [issuer, username].filter((part) => part !== null).join(" · ");
      return {
        ok: true,
        line: whose
          ? t`${whose}: a ${digits}-digit code that changes every ${period} seconds.`
          : t`a ${digits}-digit code that changes every ${period} seconds.`,
      };
    },
    keepCode: async ({ site, key, title, login }) => {
      const kept = await core.addSeed({ site }, key, { ...(title?.trim() ? { title: title.trim() } : {}), ...(login ? { login } : {}) });
      return kept.ok ? { ok: true, code: codeOf(kept.seed) } : keepCodeRefusal(kept.code, site.trim());
    },
    removeCode: async (id) => {
      await core.remove(id);
    },
    unlockCodes: async (reason) => {
      const unlocked = await core.unlockCodes(reason);
      if (unlocked.ok) return { ok: true, until: unlocked.until };
      if (unlocked.code === "cancelled" || unlocked.code === "failed") return { ok: false, reason: unlocked.code };
      if (unlocked.code === "passcode" || unlocked.code === "no_check") return { ok: false, reason: "passcode" };
      return { ok: false, reason: "offline" };
    },
    tabCode: (id) => {
      const shown = core.tabCode(id);
      if (shown.ok) return { ok: true, code: shown.code, ends: shown.ends, period: shown.period };
      return { ok: false, reason: shown.code === "locked" ? "locked" : shown.code === "gone" ? "gone" : "offline" };
    },
    lockCodes: () => core.lockCodes(),
    importExport: async (run) => {
      const imported = await importExport(core, run);
      if (imported.ok) return importWords(imported.report, imported.erase, imported.keepFile);
      if (imported.code === "cancelled") return { ok: false, cancelled: true };
      if (imported.code === "unsupported") return { ok: false, message: importInApp(), plain: true };
      if (imported.code === "file") return { ok: false, message: t`That file isn’t an export your Vault reads. Export a CSV from your password manager.` };
      if (imported.code === "too_large") return { ok: false, message: t`That file is too large to import.` };
      return {
        ok: false,
        message: imported.code === "offline" ? t`You’re offline. Try again once you’re back.` : t`Your Vault couldn’t import it. Try again.`,
      };
    },
    remove: (id) => {
      const index = useVault.getState().logins.findIndex((login) => login.id === id);
      const login = useVault.getState().logins[index];
      if (!login) return sample.remove(id);
      const message = deletedLine(login, useVault.getState().logins);
      // a second delete inside the first one's window makes the first one final
      const before = useVault.getState().undoable;
      if (before && hidden.has(before.entry.id)) void finalDelete(before.entry.id);
      hidden.add(id);
      hiddenAt += 1;
      pending.add(id);
      mirror();
      useVault.setState({ undoable: null });
      // the Undo toast a tick later, as the sample store does: its own animations need the list's change committed first
      setTimeout(() => useVault.setState({ undoable: { entry: login, index, message } }), 0);
    },
    undo: () => {
      const undoable = useVault.getState().undoable;
      if (!undoable || !hidden.has(undoable.entry.id)) return sample.undo();
      hidden.delete(undoable.entry.id);
      hiddenAt += 1;
      pending.drop(undoable.entry.id);
      useVault.setState({ undoable: null });
      mirror();
    },
    dismissUndo: () => {
      const undoable = useVault.getState().undoable;
      if (!undoable || !hidden.has(undoable.entry.id)) return sample.dismissUndo();
      useVault.setState({ undoable: null });
      void finalDelete(undoable.entry.id);
    },
  });
  mirror();
  return () => {
    unsubscribe();
    const {
      keepLogin,
      accountOf,
      setFills,
      editLogin,
      revealLogin,
      addNeverFill,
      removeNeverFill,
      remove,
      undo,
      dismissUndo,
      previewCode,
      keepCode,
      removeCode,
      unlockCodes,
      tabCode,
      lockCodes,
    } = sample;
    useVault.setState({
      keepLogin,
      accountOf,
      setFills,
      editLogin,
      revealLogin,
      addNeverFill,
      removeNeverFill,
      previewCode,
      keepCode,
      removeCode,
      unlockCodes,
      tabCode,
      lockCodes,
      importExport: sample.importExport,
      codes: [],
      deviceConfirm: null,
      remove,
      undo,
      dismissUndo,
      logins: [],
      neverFill: [],
      source: "unavailable",
      undoable: null,
    });
  };
}
