/** Testing-build only (RELEASE.podBundles): the update sheet with a fixed list of additions (`/apps/<id>?fixture=update-more`), to look at it without a pod that holds an update. */
import type { PodItemInfo } from "./index";

export const UPDATE_MORE_FIXTURE: NonNullable<PodItemInfo["update"]> = {
  version: 2,
  adds: [
    { kind: "reach", what: "https://api.example.com" },
    { kind: "key", what: "example", to: "https://api.example.com" },
    { kind: "run", what: "refresh", to: "every 6h" },
    { kind: "run", what: "digest", to: "at 08:00, 20:30 on Mon, Fri" },
  ],
};

export const updateMoreItem = (id: string): PodItemInfo => ({
  id,
  title: "Example app",
  label: "Example app",
  version: 1,
  hash: "",
  update: UPDATE_MORE_FIXTURE,
});
