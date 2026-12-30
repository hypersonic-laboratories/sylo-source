/**
 * A group, drawn: up to three of its people's discs on one plate, the person's contacts first: two corner to corner, three in a triangle, each later one
 * ringed in the colour of what it stands on. Before this phone holds who is in it, a disc of the group's own gradient with the two-people symbol. Decoration:
 * the words beside it name the group.
 *
 *   (K)              (K)
 *     (S)    or    (S) (J)      Cottage crew
 */
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { PersonDisc } from "@/features/people/PersonDisc";
import { PERSON_INK, personFill } from "@/features/people/person-disc";
import { discName, type MemberFace } from "./group-people";

/** A group with no faces to draw yet: its own gradient, picked by its chat's name, and the two-people symbol. */
export function GroupDisc({ chat, size }: { chat: string; size: number }) {
  return (
    <LinearGradient
      colors={personFill(chat)}
      start={{ x: 0.15, y: 0 }}
      end={{ x: 0.85, y: 1 }}
      style={[styles.disc, { width: size, height: size, borderRadius: size / 2 }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
    >
      <SymbolView name={{ ios: "person.2.fill", android: "group", web: "group" }} size={Math.round(size * 0.5)} tintColor={PERSON_INK} />
    </LinearGradient>
  );
}

/** The ring around a face that lies over another (pt), in the colour of what the plate stands on. */
const RING = 2;
/** A face's share of the plate: two sit corner to corner, three in a triangle, so each shows three quarters of itself or more. */
const SHARE = { two: 0.68, three: 0.56 } as const;

/** Where each face sits on a plate of 1: its top-left corner, and its size. */
function placesOf(count: number): readonly { readonly x: number; readonly y: number; readonly d: number }[] {
  if (count === 2) {
    const d = SHARE.two;
    return [
      { x: 0, y: 0, d },
      { x: 1 - d, y: 1 - d, d },
    ];
  }
  const d = SHARE.three;
  return [
    { x: (1 - d) / 2, y: 0, d },
    { x: 0, y: 1 - d, d },
    { x: 1 - d, y: 1 - d, d },
  ];
}

/**
 * Up to three faces on one plate, `size` wide in all: two corner to corner, three in a triangle, each later one ringed in `ground` where it lies over the one
 * before, so every face reads whole enough to tell. None drawn yet falls back to the group's own disc.
 */
export function FacesPlate({ chat, faces, size, ground }: { chat: string; faces: readonly MemberFace[]; size: number; ground?: string | undefined }) {
  const { colors } = useTheme();
  if (faces.length === 0) return <GroupDisc chat={chat} size={size} />;
  if (faces.length === 1) {
    const face = faces[0] as MemberFace;
    return <PersonDisc name={discName(face)} account={face.account} photo={face.photo} size={size} />;
  }
  const shown = faces.slice(0, 3);
  const places = placesOf(shown.length);
  return (
    <View style={[styles.plate, { width: size, height: size }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      {shown.map((face, index) => {
        const place = places[index] as { x: number; y: number; d: number };
        const disc = Math.round(place.d * size);
        const ring = index === 0 ? 0 : RING;
        return (
          <View
            key={face.account}
            style={[
              styles.slot,
              {
                start: Math.round(place.x * size) - ring,
                top: Math.round(place.y * size) - ring,
                padding: ring,
                borderRadius: disc / 2 + ring,
                backgroundColor: ground ?? colors.bg.canvas,
              },
            ]}
          >
            <PersonDisc name={discName(face)} account={face.account} photo={face.photo} size={disc} />
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  disc: { overflow: "hidden", alignItems: "center", justifyContent: "center", flexShrink: 0 },
  plate: { flexShrink: 0 },
  slot: { position: "absolute" },
});
