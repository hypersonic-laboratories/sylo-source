/**
 * The tab's sample world as the tab reads it (?world=tab, the sample-data build only): the fixture's data, and an update that runs. A page's
 * "Update page" starts the made-up job (./sample-update), the card shows it with Stop, and when it has written, the page's waiting facts are on
 * it. `&job=<phase>` holds the card at a phase for a still; Stop ends that too. A build with a backend has none of this (./use-data).
 */
import { useCallback, useEffect, useMemo, useState } from "react";

import type { TabData } from "./data";
import { devWorld } from "./dev";
import { DEMO_JOBS, tabDataOf } from "./fixture";
import type { TabFact, UpdateJob } from "./pipeline";
import { type SampleScope, sampleJobAt } from "./sample-update";
import type { TabDev } from "./TabView";

type Run = { ids: readonly string[]; at: number; scope: SampleScope };

export function useDevTab(params: Readonly<Record<string, string | undefined>>): { data: TabData; dev: TabDev } | undefined {
  const world = useMemo(() => devWorld(params), [params]);
  const fx = world?.fx;
  const [facts, setFacts] = useState<readonly TabFact[]>(fx?.facts ?? []);
  const [written, setWritten] = useState<ReadonlySet<string>>(() => new Set());
  const [held, setHeld] = useState(world?.job);
  const [run, setRun] = useState<Run | null>(null);
  // the clock lives in state: the compiler would hold a Date.now() read in render, and the card would never move
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    setFacts(fx?.facts ?? []);
    setWritten(new Set());
    setHeld(world?.job);
    setRun(null);
  }, [fx, world?.job]);
  useEffect(() => {
    if (run === null) return;
    setClock(Date.now());
    const t = setInterval(() => setClock(Date.now()), 150);
    return () => clearInterval(t);
  }, [run]);

  const frame = run === null ? null : sampleJobAt(clock - run.at, run.scope);
  const wrote = frame?.written === true;
  const gone = run !== null && frame?.job === null;
  useEffect(() => {
    if (!wrote || run === null) return;
    const ids = new Set(run.ids);
    setFacts((was) => was.map((f) => (f.state === "waiting" && f.page !== undefined && ids.has(f.page.id) ? { ...f, state: "onPage" as const } : f)));
    setWritten((was) => new Set([...was, ...ids]));
  }, [wrote, run]);
  useEffect(() => {
    if (gone) setRun(null);
  }, [gone]);

  const stop = useCallback(() => {
    setRun(null);
    setHeld(undefined);
  }, []);
  const updatePage = useCallback(
    (id: string) => {
      if (run !== null) return;
      const mine = facts.filter((f) => f.state === "waiting" && f.page?.id === id).length;
      setHeld(undefined);
      setRun({ ids: [id], at: Date.now(), scope: { pages: 1, facts: mine } });
    },
    [run, facts],
  );
  const job: UpdateJob | null = run !== null ? (frame?.job == null ? null : { ...frame.job, stop }) : held === undefined ? null : { ...DEMO_JOBS[held], stop };

  const data = useMemo<TabData | undefined>(() => {
    if (fx === undefined) return undefined;
    const base = tabDataOf(fx, job);
    return { ...base, facts, unwritten: new Set([...fx.unwritten].filter((id) => !written.has(id))), updatePage };
  }, [fx, facts, written, job, updatePage]);
  return world === undefined || data === undefined ? undefined : { data, dev: world.dev };
}
