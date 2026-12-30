/** The hooks of a group's screens: the list kept up while a screen shows it, one group opened for its screen and closed with it, and nothing without groups. */
import { describe, expect, test } from "vitest";

import { createHost, type Hooks } from "../../session/host.ts";
import type { Groups, GroupsView, ListedGroup, OneGroup, OpenGroupView } from "./face.ts";
import { unreadOfGroups } from "./groups.ts";
import { groupList, oneGroup } from "./use-chats.ts";

function screen<T>(body: (h: Hooks) => T): { readonly now: T; close(): void } {
  let now = undefined as T;
  const host = createHost((h) => {
    now = body(h);
  });
  host.run();
  return {
    get now() {
      host.flush();
      return now;
    },
    close: () => host.dispose(),
  };
}

const GROUP_VIEW: OpenGroupView = {
  stand: "member",
  name: "Cottage crew",
  members: [],
  invited: [],
  admin: true,
  noAdmin: false,
  closed: false,
  lines: [],
  events: [],
  waiting: [],
  steps: [],
  isOffline: false,
};

/** Groups that count who watches and what is open. */
function fakeGroups() {
  const listeners = new Set<() => void>();
  const opened: string[] = [];
  const closed: string[] = [];
  let watchers = 0;
  let view: GroupsView = { groups: [], invites: [], isRead: true };
  const groups = {
    get view() {
      return view;
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: () => {
      watchers += 1;
      return () => {
        watchers -= 1;
      };
    },
    open: (chat: string): OneGroup | undefined => {
      opened.push(chat);
      return {
        view: { ...GROUP_VIEW, name: chat },
        subscribe: () => () => undefined,
        close: () => closed.push(chat),
      } as unknown as OneGroup;
    },
  } as unknown as Groups;
  return {
    groups,
    opened,
    closed,
    watchers: () => watchers,
    change(next: GroupsView) {
      view = next;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}

describe("the group hooks", () => {
  test("give the list while the screen is there, keep it up only then, and follow a change", () => {
    const fake = fakeGroups();
    const list = screen((h) => groupList(h, fake.groups));
    expect([list.now.isRead, fake.watchers()]).toEqual([true, 1]);
    const next: GroupsView = { groups: [], invites: [{ chat: "g.x", name: "Book club", by: "kim", contacts: [], others: 0, at: 1 }], isRead: true };
    fake.change(next);
    expect(list.now).toBe(next);
    list.close();
    expect(fake.watchers()).toBe(0);
  });

  test("give nothing where there are no groups", () => {
    expect(screen((h) => groupList(h, undefined)).now).toEqual({ groups: [], invites: [], isRead: false });
    expect(screen((h) => oneGroup(h, undefined, "g.x")).now).toBeUndefined();
  });

  test("open the group on the screen, and close it with the screen", () => {
    const fake = fakeGroups();
    const one = screen((h) => oneGroup(h, fake.groups, "g.one"));
    expect(one.now?.view.name).toBe("g.one");
    expect(fake.opened).toEqual(["g.one"]);
    one.close();
    expect(fake.closed).toEqual(["g.one"]);
  });
});

describe("the badge", () => {
  test("counts a group's unread as it rings: all with alerts on, its mentions of the person on mentions, none off", () => {
    const group = (more: Partial<ListedGroup>): ListedGroup => ({ chat: "g.x", state: "member", at: 1, unread: 2, alerts: "all", hidden: false, ...more });
    const groups = [
      group({}),
      group({ alerts: "mentions", unreadMentions: 1 }),
      group({ alerts: "mentions" }),
      group({ alerts: "off" }),
      group({ hidden: true }),
      group({ state: "left" }),
    ];
    expect(unreadOfGroups(groups)).toBe(3);
  });
});
