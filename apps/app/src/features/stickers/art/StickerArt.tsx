/**
 * StickerArt: one sticker, drawn in code (the stickers design, "Art direction"). No images: the pack's die-cut shape with its white rim and a
 * soft shadow under it, the person's creature in a still pose filling about 70% of the shape, and the sticker's prop over its paw.
 *
 *   <StickerArt id="hello-connected" size={88} species={stickerLook(current)} state="earned" />
 *   <StickerArt id="day-sent" size={88} species="fox" state="locked" />          // the silhouette to earn: no creature
 *   <StickerArt id="sec-night-owl" size={88} species="fox" state="secret" />     // a dashed "?" slot
 *
 * - The creature is a prop of the art: callers pass the person's current one (./look.ts `stickerLook`), so a look change redraws every
 *   sticker, earned ones included. The species the book stored when one was earned is history and is never passed here.
 * - Finishes: `paper` is matte; `foil` has a metallic rim and one diagonal light that sweeps across as it appears; `holo` has a rainbow sheen
 *   over the face (a quarter strength) that moves with `tilt`, and the same sweep. Reduce Motion: no sweep. `shine={false}`: no sweep (a
 *   book scrolled back to a sticker it has shown).
 * - Locked: the filmed sticker's silhouette, in the person's current look (`species`), as one flat ink
 *   shape (./raise.ts: 12% on light, 18% on dark), no border, no shine. Where there's no image (drawn creatures, an id no set has): the
 *   shape in ink at 10% and the prop's outline at 30%, no creature, no finish. Secret: a dashed outline and "?", either way.
 * - Dark mode: the white rim becomes a 1 pt hairline, so a row of stickers doesn't glow on a dark page; the face stays pale (a sticker is a
 *   thing, the same in any light).
 * - Drawn flat: the book rotates it to its seeded tilt (model.ts stickerTilt), the detail view by the drag. `tilt` here only moves the holo.
 * - Decorative to screen readers: whatever holds it (the book's button, the celebration) says the sticker's name and state.
 *
 * - Filmed (presence/media/art.ts): an earned sticker whose image exists for its species and id is that image (./StickerImage), its own
 *   white die-cut in it, raised like a real sticker (a contact shadow and a soft ambient one, a thin light on its top edge), with the
 *   same holo sheen and sweep over it. `lifted` (pressed in the book): the ambient shadow drops and spreads.
 *
 * Layers, back to front: the shape (shadow, rim, face, holo, the shape's detail) in one SVG; the creature (presence/rig StillCreature: the
 * rig's still pose drawn as one picture, and on the web one image per look, so a book of 35 mounts in about a tenth of a second, without
 * what floats round it, which would cross the die-cut); the prop and the sweep in a second SVG. All in a 120-unit box scaled to `size`.
 */
import type { StickerFinish } from "@sylo/protocol/client/stickers";
import { memo, useId } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { ClipPath, Defs, G, LinearGradient, Path, Stop, Text as SvgText } from "react-native-svg";

import { colors, type Scheme, useTheme } from "../../../design";
import { type CreatureArt, useCreatureArt } from "../../../presence/media/art";
import { StillCreature } from "../../../presence/rig/StillCreature";
import { speciesArt } from "../../../presence/rig/species";
import type { Species } from "../../../presence/store";
import { earnedStickerImage, lockedStickerImage } from "./image";
import { artFor, CREATURE_SPOTS, faceOf, holoWedges, propSpotOn, type StickerState, stickerTilt } from "./model";
import { PROPS, type Prop, type PropRole } from "./props";
import { silhouetteColor } from "./raise";
import { StickerImage } from "./StickerImage";
import { shapePath } from "./shapes";
import { Sweep } from "./sweep";

export type StickerArtProps = {
  /** The sticker's catalog id. An id the catalog doesn't know is drawn as a plain sticker (a newer one), never nothing. */
  id: string;
  /** The side of the square it's drawn in (pt). */
  size: number;
  /** The creature to draw (a secret slot draws none). */
  species: Species;
  state: StickerState;
  /** Default: the catalog's. */
  finish?: StickerFinish;
  /** Degrees the sticker is tilted, which the holo sheen follows. Default: its seeded tilt. */
  tilt?: number;
  /** Draw it for this scheme rather than the app's (the lab shows both side by side). */
  scheme?: Scheme;
  /** Play the light sweep once as it appears (foil and holo, earned, Reduce Motion off). Default true. */
  shine?: boolean;
  /** Filmed or drawn whatever the switch says (the lab's side-by-side). */
  art?: CreatureArt;
  /** Pressed: a filmed earned sticker's ambient shadow drops and spreads, as if lifted off the page. */
  lifted?: boolean;
};

const BOX = 120;
const RIM = 6;
/** Outlines on props, and the creature's own ink (the rig's). */
const INK = "#2E2420";
const WHITE = "#FFFFFF";
/** The foil rim: brushed silver, bright where the light catches it. */
const FOIL = ["#FFFFFF", "#C4CAD3", "#F7F8FA", "#A2A9B5", "#EEF0F3"];
/** The holo rim: pale rainbow. */
const HOLO_RIM = ["#FFD3E6", "#D3E2FF", "#D2FBEA", "#FFF2BF", "#E7D3FF"];

function StickerArtBase({ id, size, species, state, finish, tilt, scheme, shine = true, art: forced, lifted = false }: StickerArtProps) {
  const theme = useTheme();
  const switched = useCreatureArt();
  const mode = scheme ?? theme.scheme;
  const dark = mode === "dark";
  const ink = colors[mode].text.primary;
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const art = artFor(id);
  const shape = shapePath(art.shape);
  const look = finish ?? art.finish;
  const u = size / BOX;

  if (state === "secret") {
    return (
      <View style={{ width: size, height: size }} {...HIDDEN}>
        <Svg width={size} height={size} viewBox={`0 0 ${BOX} ${BOX}`}>
          <Path d={shape.d} fill={ink} fillOpacity={0.04} stroke={ink} strokeOpacity={0.35} strokeWidth={2} strokeDasharray="6 5" strokeLinejoin="round" />
          <SvgText x={60} y={art.shape === "star" ? 80 : 76} fontSize={44} fontWeight="700" fill={ink} fillOpacity={0.4} textAnchor="middle">
            ?
          </SvgText>
        </Svg>
      </View>
    );
  }

  const prop: Prop = PROPS[art.prop];
  if (state === "locked") {
    const outline = lockedStickerImage(forced ?? switched, species, id);
    if (outline !== null) {
      return (
        <View style={{ width: size, height: size }} {...HIDDEN}>
          <StickerImage source={outline} size={size} finish={look} tilt={0} shine={false} scheme={mode} silhouette={silhouetteColor(ink, mode)} />
        </View>
      );
    }
    return (
      <View style={{ width: size, height: size }} {...HIDDEN}>
        <Svg width={size} height={size} viewBox={`0 0 ${BOX} ${BOX}`}>
          <Path d={shape.d} fill={ink} fillOpacity={0.1} />
          <G opacity={0.3} transform={`translate(${60 - 28} ${60 - 28}) scale(${56 / 40})`}>
            <PropParts prop={prop} paint={() => "none"} ink={ink} outline />
          </G>
        </Svg>
      </View>
    );
  }

  const image = earnedStickerImage(forced ?? switched, species, id);
  if (image !== null) {
    return (
      <View style={{ width: size, height: size }} {...HIDDEN}>
        <StickerImage source={image} size={size} finish={look} tilt={tilt ?? stickerTilt(id)} shine={shine} scheme={mode} lifted={lifted} />
      </View>
    );
  }

  const creature = speciesArt(species);
  const palette: Record<PropRole, string> = { body: creature.body, light: creature.light, paw: creature.paw, ink: INK, accent: prop.accent, white: WHITE };
  const spot = CREATURE_SPOTS[art.shape];
  const place = propSpotOn(art.pose, art.shape);
  const shiny = look !== "paper";
  const rimFill = look === "foil" ? `url(#${uid}foil)` : look === "holo" ? `url(#${uid}holo)` : WHITE;
  const hairline = (shiny ? 2 : 1) / u;
  const face = faceOf(art.pack);

  return (
    <View style={{ width: size, height: size }} {...HIDDEN}>
      <Svg width={size} height={size} viewBox={`0 0 ${BOX} ${BOX}`} style={StyleSheet.absoluteFill}>
        <Defs>
          <ClipPath id={`${uid}clip`}>
            <Path d={shape.d} />
          </ClipPath>
          {look === "foil" ? <Stops id={`${uid}foil`} colors={FOIL} /> : null}
          {look === "holo" ? <Stops id={`${uid}holo`} colors={HOLO_RIM} /> : null}
        </Defs>
        {/* the shadow: the rimmed shape again, a little lower, soft (two passes, no blur filter: cheap in a book of 35) */}
        <Path
          d={shape.d}
          transform="translate(0 3.5)"
          fill="#000"
          stroke="#000"
          strokeWidth={RIM * 2 + 3}
          strokeLinejoin="round"
          opacity={dark ? 0.22 : 0.05}
        />
        <Path d={shape.d} transform="translate(0 2)" fill="#000" stroke="#000" strokeWidth={RIM * 2} strokeLinejoin="round" opacity={dark ? 0.3 : 0.12} />
        {dark ? null : <Path d={shape.d} fill={WHITE} stroke={rimFill} strokeWidth={RIM * 2} strokeLinejoin="round" />}
        <Path d={shape.d} fill={face} />
        {look === "holo" ? (
          <G clipPath={`url(#${uid}clip)`} opacity={0.25}>
            {holoWedges(tilt ?? stickerTilt(id)).map((wedge) => (
              <Path key={wedge.color} d={wedge.d} fill={wedge.color} />
            ))}
          </G>
        ) : null}
        {shape.detail ? <Detail d={shape.detail} ticket={art.shape === "ticket-stub"} /> : null}
        {dark ? (
          <Path d={shape.d} fill="none" stroke={shiny ? rimFill : WHITE} strokeOpacity={shiny ? 1 : 0.7} strokeWidth={hairline} strokeLinejoin="round" />
        ) : null}
      </Svg>
      <View style={{ position: "absolute", left: spot.x * u, top: spot.y * u }}>
        {/* no thought cloud, z's, alert or sparkles: they float past a star's arms and a circle's edge, and the prop is its one accent */}
        <StillCreature species={species} state={art.pose} size={spot.size * u} shadow={false} effects={false} />
      </View>
      <Svg width={size} height={size} viewBox={`0 0 ${BOX} ${BOX}`} style={StyleSheet.absoluteFill}>
        <G transform={`translate(${place.x - place.size / 2} ${place.y - place.size / 2}) scale(${place.size / 40}) rotate(${place.turn} 20 20)`}>
          <PropParts prop={prop} paint={(role) => palette[role]} ink={INK} />
        </G>
        {/* its own clip: on iOS and Android an SVG's defs don't reach another SVG */}
        {shiny && shine ? <Sweep id={`${uid}top`} shape={shape.d} /> : null}
      </Svg>
    </View>
  );
}

/** One sticker (see the file's comment). Memoised: a book of 35 redraws none of them when one changes. */
export const StickerArt = memo(StickerArtBase);

const HIDDEN = { pointerEvents: "none", accessibilityElementsHidden: true, importantForAccessibility: "no-hide-descendants", "aria-hidden": true } as const;

/** A diagonal gradient for a rim: across the box, top left to bottom right. */
function Stops({ id, colors: stops }: { id: string; colors: readonly string[] }) {
  return (
    <LinearGradient id={id} x1="0" y1="0" x2={BOX} y2={BOX} gradientUnits="userSpaceOnUse">
      {stops.map((color, i) => (
        <Stop key={color} offset={i / (stops.length - 1)} stopColor={color} />
      ))}
    </LinearGradient>
  );
}

/** The shape's detail: the page's folded corner (the back of the paper, a touch darker), or the ticket's dashed tear line. */
function Detail({ d, ticket }: { d: string; ticket: boolean }) {
  if (ticket) return <Path d={d} stroke={INK} strokeOpacity={0.25} strokeWidth={1.4} strokeDasharray="3 3" strokeLinecap="round" />;
  return <Path d={d} fill={WHITE} stroke={INK} strokeOpacity={0.12} strokeWidth={1} strokeLinejoin="round" />;
}

/** A prop's parts, painted by role; `outline`: every part as an ink outline only (a locked sticker). */
function PropParts({ prop, paint, ink, outline = false }: { prop: Prop; paint: (role: PropRole) => string; ink: string; outline?: boolean }) {
  return (
    <>
      {prop.parts.map((part, i) => {
        if ("text" in part) {
          return (
            <SvgText
              key={i}
              x={part.x}
              y={part.y}
              fontSize={part.size}
              fontWeight="800"
              textAnchor="middle"
              fill={outline ? "none" : paint(part.fill)}
              stroke={outline ? ink : undefined}
              strokeWidth={outline ? 1 : undefined}
            >
              {part.text}
            </SvgText>
          );
        }
        return (
          <Path
            key={i}
            d={part.d}
            fill={outline || !part.fill ? "none" : paint(part.fill)}
            stroke={outline ? ink : part.stroke ? paint(part.stroke) : undefined}
            strokeWidth={outline ? Math.max(part.width ?? 1.8, 1.6) : (part.width ?? 1.8)}
            strokeLinecap="round"
            strokeLinejoin="round"
            opacity={outline ? 1 : (part.opacity ?? 1)}
          />
        );
      })}
    </>
  );
}
