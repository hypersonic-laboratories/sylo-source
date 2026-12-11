// `sylo web places` at the edge (commands spec; client protocol, rule 1102): lab's `places` capability only. The command resolves where `--near` is (else the person's own place,
// by their own word), asks the places provider (`apps/edge/src/model/places.ts`, the only code that does) for what is near it, and HOLDS what came back here, for the turn or the
// task that asked, in this object's memory alone: the pins stay in code, and the model reads names, kinds and addresses. When the work commits its reply, `heldOf` hands the held
// places to the commit hook, which draws the map (`uiWithHeldPlaces`). A scope's results are dropped when the work ends, and nothing here is persisted or shared across objects.

import { CommandError } from "@sylo/cli/command";
import type { PlaceHit, Places, PlacesFound } from "@sylo/cli/context";
import { type UiHeld, type UiHeldPlace, type UiPin, uiMapPinned, uiMapPlaces, uiWithHeldPlaces, uiWithPins, uiWithTableMap } from "@sylo/protocol/client/ui";
import type { Geocoder } from "../model/geocode.ts";
import { type FoundPlace, PlacesError, type PlacesSearch } from "../model/places.ts";
import type { SpendGuard } from "../model/spend.ts";

/** The most scopes held at once: a turn and a few tasks. The oldest goes first, so memory stays bounded even if an ending is missed. */
const SCOPES_MOST = 8;
/** The most places held for one scope, over its searches. */
const PLACES_HELD_MOST = 12;

interface Held {
  places: readonly UiHeldPlace[];
  anchor: { readonly name: string; readonly address: string; readonly at: UiPin } | undefined;
  title: string | undefined;
  /** Whether a map of the search went out in a message of the scope. */
  drawn: boolean;
}

/** What a search found, to be held. */
interface Found {
  readonly places: readonly UiHeldPlace[];
  readonly anchor: Held["anchor"];
  readonly title: string | undefined;
}

/** What each turn's or task's place searches found, by the scope's own name (`turn:<id>`, `run:<id>`). */
export class PlacesHeld {
  readonly #held = new Map<string, Held>();

  /** One more search of the scope: it takes the scope's place among the newest. */
  begin(scope: string): void {
    const held: Held = this.#held.get(scope) ?? { places: [], anchor: undefined, title: undefined, drawn: false };
    this.#held.delete(scope);
    this.#held.set(scope, held);
    for (const oldest of this.#held.keys()) {
      if (this.#held.size <= SCOPES_MOST) {
        break;
      }
      this.#held.delete(oldest);
    }
  }

  /** What a search found, newest first, with the anchor and title of the newest. */
  keep(scope: string, found: Found): void {
    const held = this.#held.get(scope);
    if (held === undefined) {
      return;
    }
    const seen = new Set<string>();
    held.drawn = false;
    held.places = [...found.places, ...held.places]
      .filter((place) => {
        const key = `${place.name.toLowerCase()}|${place.address.toLowerCase()}`;
        return !seen.has(key) && seen.add(key);
      })
      .slice(0, PLACES_HELD_MOST);
    held.anchor = found.anchor;
    held.title = found.title;
  }

  /** What the scope's searches found, for the commit hook; none when it made none or found nothing. */
  heldOf(scope: string): UiHeld | undefined {
    const held = this.#held.get(scope);
    if (held === undefined || held.places.length === 0) {
      return undefined;
    }
    return {
      places: held.places,
      ...(held.drawn ? { drawn: true as const } : {}),
      ...(held.anchor === undefined ? {} : { anchor: held.anchor }),
      ...(held.title === undefined ? {} : { title: held.title }),
    };
  }

  /** A map of the scope's search went out: the scope's later messages are not given another. */
  drawn(scope: string): void {
    const held = this.#held.get(scope);
    if (held !== undefined) {
      held.drawn = true;
    }
  }

  /** The scope's work ended: what it held goes. */
  drop(scope: string): void {
    this.#held.delete(scope);
  }
}

export interface PlacesHost {
  readonly scope: string;
  readonly held: PlacesHeld;
  readonly search: PlacesSearch;
  readonly geocoder: () => Geocoder;
  /** The guard the search and the lookups are booked on: the turn's own, or the task's. */
  readonly guard: () => SpendGuard;
  /** Where the person is by their own word, when `--near` is left out. */
  readonly ownPlace: () => Promise<string | undefined>;
  readonly signal?: AbortSignal;
}

const NO_NEAR = {
  code: "invalid_flag_value",
  message: "Couldn't place --near.",
  hint: 'Give --near a street address or a city, such as --near "775 Filbert St, San Francisco".',
} as const;

const oneLine = (text: string, most: number): string => {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length <= most ? line : `${line.slice(0, most - 1)}…`;
};

const meta = (place: FoundPlace): string | undefined => {
  const line = [place.category, place.price].filter((part) => part !== undefined && part !== "").join(" · ");
  return line === "" ? undefined : oneLine(line, 80);
};

/** Where `--near` is, or the person's own place when it is left out; a `CommandError` the model can act on when neither can be placed. */
async function resolveNear(
  host: PlacesHost,
  near: string | undefined,
  guard: SpendGuard,
): Promise<{ readonly text: string; readonly at: UiPin; readonly own: boolean }> {
  const given = near?.trim();
  const own = given === undefined || given === "";
  const text = own ? (await host.ownPlace().catch(() => undefined))?.trim() : given;
  const at = text === undefined || text === "" ? undefined : await host.geocoder().locate(text, guard);
  if (text === undefined || at === undefined) {
    throw new CommandError(NO_NEAR);
  }
  return { text, at, own };
}

/** The provider's answer, or what the model is told when the day or the provider has none. */
async function searchOrTell(
  host: PlacesHost,
  request: { readonly query: string; readonly limit: number },
  around: UiPin,
  guard: SpendGuard,
): Promise<readonly FoundPlace[]> {
  try {
    return await host.search.search({ query: request.query, around, limit: request.limit }, guard);
  } catch (error) {
    if (error instanceof PlacesError) {
      throw new CommandError(
        {
          code: "unavailable",
          message: error.reason === "failed" ? "The place search is not answering." : "Place searches are used up for today.",
          hint: "Say so in a few words and suggest where to look; draw no map.",
        },
        { cause: error },
      );
    }
    throw error;
  }
}

function heldPlace(place: FoundPlace): UiHeldPlace {
  const kind = meta(place);
  return {
    name: oneLine(place.name, 80),
    address: oneLine(place.address, 200),
    at: place.at,
    ...(kind === undefined ? {} : { meta: kind }),
    ...(place.phone === undefined ? {} : { phone: place.phone }),
    ...(place.site === undefined ? {} : { url: place.site }),
  };
}

function hitOf(place: FoundPlace, index: number): PlaceHit {
  return {
    handle: `p${index + 1}`,
    name: place.name,
    ...(place.category === undefined ? {} : { category: place.category }),
    ...(place.price === undefined ? {} : { price: place.price }),
    address: place.address,
    ...(place.hours === undefined ? {} : { hours: place.hours }),
    ...(place.phone === undefined ? {} : { phone: place.phone }),
    ...(place.site === undefined ? {} : { site: place.site }),
  };
}

/** The `Places` a turn's or task's context carries (`SyloContext.places`). */
export function placeSearchOf(host: PlacesHost): Places {
  return {
    async find(request): Promise<PlacesFound> {
      host.held.begin(host.scope);
      const guard = host.guard();
      const near = await resolveNear(host, request.near, guard);
      const found = await searchOrTell(host, request, near.at, guard);
      host.held.keep(host.scope, {
        places: found.map(heldPlace),
        anchor: { name: oneLine(near.text.split(",")[0] ?? near.text, 80), address: oneLine(near.text, 200), at: near.at },
        title: oneLine(request.query.charAt(0).toUpperCase() + request.query.slice(1), 80),
      });
      return { near: oneLine(near.text, 200), own: near.own, places: found.map(hitOf) };
    },
  };
}

export interface DrawHost {
  readonly held: PlacesHeld;
  readonly geocoder: () => Geocoder;
  /** The person's own place, for an address that names no locality of its own. */
  readonly near?: () => Promise<string | undefined>;
}

/**
 * The committed message with its map (client protocol, rules 1098 and 1102): where the work's place search held places, a model's own `Map` is pinned from them with no lookup, or, with
 * none written, the map code builds from them is added, and a table that repeats it is dropped; the addresses still without a pin are then placed by the geocoder, asked by name and
 * address when the address names no house number. A message with no map and nothing held is returned as it is, with no call.
 */
export async function drawMaps(text: string, scope: string, guard: SpendGuard, host: DrawHost): Promise<string> {
  const held = host.held.heldOf(scope);
  const withHeld = held === undefined ? text : uiWithHeldPlaces(text, held);
  if (held !== undefined && withHeld !== text) {
    host.held.drawn(scope);
  }
  // A reply that lists places in a table and drew no map gets one from the table's rows, once the account's day allows it.
  const tabled = held?.drawn === true || withHeld.includes("Map(") ? withHeld : uiWithTableMap(withHeld);
  const drawn = tabled !== withHeld && guard.allows() ? tabled : withHeld;
  const asked = uiMapPlaces(drawn);
  if (asked === undefined) {
    return drawn;
  }
  const pinned = uiMapPinned(drawn);
  const open = asked.spots.flatMap((_, index) => (pinned?.spots[index] === true ? [] : [index]));
  const anchorOpen = asked.anchor !== undefined && pinned?.anchor !== true;
  if (open.length === 0 && !anchorOpen) {
    return drawn;
  }
  const anchor = anchorOpen && asked.anchor !== undefined ? { anchor: asked.anchor } : {};
  const found = await host.geocoder().place(
    {
      ...anchor,
      spots: open.map((index) => asked.spots[index] ?? ""),
      names: open.map((index) => asked.names[index] ?? ""),
      ...(host.near === undefined ? {} : { near: host.near }),
      around: held?.anchor?.at,
    },
    guard,
  );
  const spots = asked.spots.map((_, index) => {
    const at = open.indexOf(index);
    return at < 0 ? undefined : found.spots[at];
  });
  return uiWithPins(drawn, { ...(found.anchor === undefined ? {} : { anchor: found.anchor }), spots });
}
