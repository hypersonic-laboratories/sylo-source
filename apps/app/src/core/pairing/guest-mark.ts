// A browser's grant marked as a guest's at the person's Sylo, from the device that approves it (the edge's `/dev/guest`, apps/edge/src/guest.ts). The route exists on the dev
// deployment alone: anywhere else it answers as a path never there, so `available` is false and the approval sheet draws no choice.

type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export const GUEST_PATH = "/dev/guest";

export interface GuestMarks {
  /** Whether this deployment takes a mark. */
  readonly available: () => Promise<boolean>;
  /** Marks the login whose grant has this id (base64url); true only once the Sylo says it holds the mark. */
  readonly mark: (grant: string, label: string) => Promise<boolean>;
}

export function guestMarks(edgeOrigin: string, edgeToken: () => Promise<string>, send: Fetch = (url, init) => fetch(url, init)): GuestMarks {
  const headers = async (): Promise<Record<string, string>> => ({ authorization: `Bearer ${await edgeToken()}` });
  return {
    available: async () => {
      try {
        const response = await send(`${edgeOrigin}${GUEST_PATH}`, { method: "GET", headers: await headers() });
        return response.status === 200 && (await response.json()).markable === true;
      } catch {
        return false;
      }
    },
    mark: async (grant, label) => {
      try {
        const response = await send(`${edgeOrigin}${GUEST_PATH}`, {
          method: "POST",
          headers: { ...(await headers()), "content-type": "application/json" },
          body: JSON.stringify({ grant, label }),
        });
        return response.status === 200 && (await response.json()).marked === true;
      } catch {
        return false;
      }
    },
  };
}
