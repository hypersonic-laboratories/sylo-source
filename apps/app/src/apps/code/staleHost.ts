import type { Host, Session } from "./model";

/**
 * A computer that is linked again after a sign-in is a new host record for the same Mac (it keeps its `machine` id, client protocol rule 825), and the sessions the app
 * kept under the old record would stay on a record that is never back: dimmed in the list and refused as `offline` for good while the Mac is up. A session on an offline
 * computer is read as on the online one with the same machine id; where that computer lists the same session already, the stale copy is dropped. Nothing stored is rewritten.
 */
/** Each record of a computer that is off, by id, with the online record of the same Mac that stands for it. */
export function staleHostsOf(hosts: readonly Host[]): ReadonlyMap<string, Host> {
  const live = new Map<string, Host>();
  for (const h of hosts) if (h.online && h.machine !== undefined) live.set(h.machine, h);
  // a record with no machine id to match (an older Sylo, a record the list kept) is the same Mac when an online one answers to the very same name it gave
  const named = new Map<string, Host[]>();
  for (const h of hosts) if (h.online && h.unnamed !== true && h.label !== "") named.set(h.label, [...(named.get(h.label) ?? []), h]);
  const stale = new Map<string, Host>();
  for (const h of hosts) {
    if (h.online) continue;
    const byMachine = h.machine === undefined ? undefined : live.get(h.machine);
    const sameName = h.unnamed === true ? undefined : named.get(h.label);
    const to = byMachine ?? (sameName?.length === 1 ? sameName[0] : undefined);
    if (to !== undefined && to.id !== h.id) stale.set(h.id, to);
  }
  return stale;
}

export function resolveStaleHosts(hosts: readonly Host[], sessions: readonly Session[]): readonly Session[] {
  const online = new Set(hosts.filter((h) => h.online).map((h) => h.id));
  // a session id names one transcript: a copy on a computer that is off, while an online computer lists that same session, is a stale record of it (a Mac linked again keeps
  // its old record, and the list kept on this device keeps that record's rows), whatever the two records say of their machine
  const listedLive = new Set(sessions.filter((s) => online.has(s.hostId)).map((s) => s.session ?? s.key));
  const own = sessions.filter((s) => online.has(s.hostId) || !listedLive.has(s.session ?? s.key));
  const stale = staleHostsOf(hosts);
  const held = new Set(own.filter((s) => !stale.has(s.hostId)).map((s) => `${s.hostId}\n${s.session ?? s.key}`));
  const out: Session[] = [];
  for (const s of own) {
    const to = stale.get(s.hostId);
    if (to === undefined) out.push(s);
    else if (!held.has(`${to.id}\n${s.session ?? s.key}`)) out.push({ ...s, hostId: to.id });
  }
  return out.length === sessions.length && out.every((s, i) => s === sessions[i]) ? sessions : out;
}

/** The same, answering the very same array and session objects while nothing they come from changed (the snapshot compares by identity). */
export function staleHostResolver(): (hosts: readonly Host[], sessions: readonly Session[]) => readonly Session[] {
  const moved = new WeakMap<Session, { readonly to: string; readonly session: Session }>();
  let last: readonly Session[] = [];
  return (hosts, sessions) => {
    const next = resolveStaleHosts(hosts, sessions).map((s) => {
      if (sessions.includes(s)) return s;
      const from = sessions.find((o) => o.key === s.key && o.run === s.run && o.session === s.session && o.hostId !== s.hostId);
      if (from === undefined) return s;
      const kept = moved.get(from);
      if (kept !== undefined && kept.to === s.hostId) return kept.session;
      moved.set(from, { to: s.hostId, session: s });
      return s;
    });
    if (next.length === last.length && next.every((s, i) => s === last[i])) return last;
    last = next;
    return next;
  };
}
