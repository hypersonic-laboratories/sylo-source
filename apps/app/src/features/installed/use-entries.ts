/**
 * The rows of the Apps, skills & souls page, from the stores that hold them: the apps the record places (the build's own and each pod app), the skills (built in, with their
 * switch, and installed) and the souls (your Sylo's own, and installed). One row is one `Entry`; its page is found by the same `kind`, `id` and `origin`.
 */
import { t } from "@lingui/core/macro";
import { useMemo } from "react";
import { type PodSource, podAppById, usePodApps, usePodBuiltins, usePodOthers } from "@/apps/registry";
import { appLabel } from "@/features/apps/label";
import { useSoulSource, useSoulState } from "@/features/sylo/customize/soul/use-soul";
import { GROUPS, type Group } from "@/nav/apps";
import { useApps } from "@/nav/use-apps";
import { type Kind, OWN_SOUL } from "./model";

/** Where an item is kept: built into Sylo, or installed on your Sylo (the pod's registry). */
export type Origin = "builtin" | "pod";

export interface Entry {
  readonly kind: Kind;
  readonly id: string;
  readonly origin: Origin;
  readonly name: string;
  readonly source: PodSource | "builtin";
  /** A built-in skill's switch is off. */
  readonly off?: boolean;
  /** An installed skill replaces this built-in one, so its switch has nothing to do. */
  readonly replaced?: boolean;
  /** A built-in skill's own line. */
  readonly line?: string;
  /** The soul in use. */
  readonly active?: boolean;
  /** An app's place in Manage apps. */
  readonly group?: Group | null;
}

/** What your Sylo's own soul is called, in the language on screen. */
export const ownSoulName = (): string => t`Your Sylo's soul`;

export function useEntries(): { apps: readonly Entry[]; skills: readonly Entry[]; souls: readonly Entry[]; soulEdited: boolean; soulEditable: boolean } {
  const { apps: ids, placement } = useApps();
  const podApps = usePodApps();
  const builtins = usePodBuiltins();
  const others = usePodOthers();
  const soul = useSoulState(useSoulSource());
  return useMemo(() => {
    const apps = ids.map((id): Entry => {
      const pod = podAppById(id) ?? podApps.find((app) => app.id === id);
      const group = GROUPS.find((g) => placement[g].includes(id)) ?? null;
      return { kind: "app", id, origin: pod === undefined ? "builtin" : "pod", name: appLabel(id), source: pod?.source ?? "builtin", group };
    });
    const skills: Entry[] = [
      ...builtins.map(
        (item): Entry => ({
          kind: "skill",
          id: item.id,
          origin: "builtin",
          name: item.title,
          source: "builtin",
          line: item.subtitle,
          off: item.off,
          replaced: item.replaced,
        }),
      ),
      ...others
        .filter((item) => item.kind === "skill")
        .map((item): Entry => ({ kind: "skill", id: item.id, origin: "pod", name: item.name, source: item.source })),
    ];
    const installed = others.filter((item) => item.kind === "soul");
    const souls: Entry[] = [
      { kind: "soul", id: OWN_SOUL, origin: "builtin", name: ownSoulName(), source: "builtin", active: !installed.some((item) => item.active) },
      ...installed.map((item): Entry => ({ kind: "soul", id: item.id, origin: "pod", name: item.name, source: item.source, active: item.active })),
    ];
    return { apps, skills, souls, soulEdited: soul.edited, soulEditable: soul.editable && soul.status !== "older" };
  }, [ids, placement, podApps, builtins, others, soul.edited, soul.editable, soul.status]);
}
