/**
 * Where it is kept, on a Pod: the places the room comes from, a bucket among them where the person gave their computer one, and the way to add one.
 *
 *   Where it is kept
 *   ▭ This computer          412 GB of 1 TB given to your Drive
 *   ▭ Wasabi                 12 GB of 100 GB given to your Drive          ›   (tap: Remove)
 *   ☁ Sylo cloud             Backups and a copy of your Vault, outside the bar
 *   ＋ Add a bucket                                                        ›   (on the computer that keeps the Sylo only)
 *
 * A bucket that can't be reached says so, and one being removed says how much is left to move. A phone, or any window that is not the keeping computer, shows the
 * same rows from the usage answer and, in place of "Add a bucket", where it is done (./bucket.ts phoneLine).
 */

import { t } from "@lingui/core/macro";
import { useState } from "react";
import type { DrivePlace } from "@/core/files/drive-usage";
import { refreshStorage } from "@/core/files/storage";
import { Group, Row } from "@/features/settings/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { librarySource } from "../source";
import { sizeOf } from "../words";
import { BucketSheet } from "./BucketSheet";
import { added, addTitle, buckets, MAX_BUCKETS, phoneLine, rowLine } from "./bucket";
import type { StorageView } from "./model";
import { RemoveBucketSheet } from "./RemoveBucketSheet";
import { driveBuckets, useBucketStanding } from "./use-buckets";

const DISK = { ios: "laptopcomputer", android: "computer", web: "computer" } as const;
const CLOUD = { ios: "cloud", android: "cloud", web: "cloud" } as const;
const BUCKET = { ios: "externaldrive", android: "storage", web: "storage" } as const;
const PLUS = { ios: "plus", android: "add", web: "add" } as const;

const iconOf = (place: DrivePlace) => (place.kind === "disk" ? DISK : place.kind === "s3" ? BUCKET : CLOUD);
const titleOf = (place: DrivePlace) => place.name ?? (place.kind === "disk" ? t`This computer` : place.kind === "s3" ? t`Bucket` : t`Sylo cloud`);

function lineOf(place: DrivePlace): string {
  if (place.role !== "store") return t`Backups and a copy of your Vault, outside the bar`;
  if (place.kind === "s3") return rowLine(place);
  const used = sizeOf(place.used);
  const capacity = sizeOf(place.capacity);
  return t`${used} of ${capacity} given to your Drive`;
}

export function PlacesGroup({ view, onNote }: { view: StorageView; onNote?: (note: string) => void }) {
  useLanguageUpdates();
  const { here, pod } = useBucketStanding(view.givenBy !== undefined);
  const [asking, setAsking] = useState<"add" | { remove: string } | undefined>(undefined);
  const places = view.places ?? [];
  const mine = buckets(places);
  const removing = typeof asking === "object" ? mine.find((place) => place.id === asking.remove) : undefined;
  const again = () => refreshStorage(() => librarySource.usage());
  if (!view.places && !here && !pod) return null;
  return (
    <>
      <Group title={t`Where it is kept`}>
        {places.map((place) => (
          <Row
            key={place.id}
            icon={iconOf(place)}
            title={titleOf(place)}
            line={lineOf(place)}
            {...(place.role === "store" ? {} : { detail: sizeOf(place.used) })}
            {...(here && place.kind === "s3" && place.state !== "leaving"
              ? { chevron: true, onPress: () => setAsking({ remove: place.id }), accessibilityHint: t`Shows Remove` }
              : {})}
          />
        ))}
        {here && mine.length < MAX_BUCKETS ? (
          <Row
            icon={PLUS}
            title={addTitle()}
            tone="action"
            chevron
            onPress={() => setAsking("add")}
            accessibilityHint={t`Opens a form to add a storage bucket`}
          />
        ) : null}
        {!here && pod ? <Row title={phoneLine()} /> : null}
      </Group>
      {asking === "add" ? (
        <BucketSheet
          bridge={driveBuckets}
          onClose={() => setAsking(undefined)}
          onAdded={() => {
            void again();
            onNote?.(added());
          }}
        />
      ) : null}
      {removing ? (
        <RemoveBucketSheet bridge={driveBuckets} place={removing} all={places} onClose={() => setAsking(undefined)} onRemoved={() => void again()} />
      ) : null}
    </>
  );
}
