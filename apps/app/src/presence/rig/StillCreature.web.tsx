/**
 * StillCreature (web): a creature held in a state's still pose, drawn once per look and then reused as an image. The first creature of a
 * look (species, pose, fine detail or not, shadow or not, effects or not) draws the still SVG (AvatarSvg.tsx stillPictures) and, once it is in the page,
 * keeps its markup for the session as an image; every other creature of that look is an <img> of it. A browser decodes an image once
 * however many show it, so a sticker book of 35 costs a few SVG drawings and 35 images rather than 35 trees of a few hundred SVG elements.
 *
 * - It looks exactly as the still SVG does: the same pictures, in the same frame (the body turning in depth in its own view), and the image
 *   is the SVG the page drew, its font included (an image's SVG sees nothing of the page).
 * - While the first of a look is being drawn, the others of that look wait a beat, empty, then show it. If the one drawing goes before it
 *   finishes, the next waiting takes over.
 * - Ids can't collide: each image is a document of its own.
 */
import { useEffect, useId, useLayoutEffect, useReducer, useRef } from "react";
import { View } from "react-native";

import { FINE_FROM, type StillAvatarProps, StillFrame, type StillPicture, stillPictures } from "./AvatarSvg";

export type { StillAvatarProps as StillCreatureProps } from "./AvatarSvg";

type Image = StillPicture & { readonly uri: string };

/** Every look drawn so far: its pictures as images. */
const IMAGES = new Map<string, readonly Image[]>();
/** Looks that couldn't be kept as images (the page wasn't laid out as expected): every creature of them draws its own SVG. */
const UNKEPT = new Set<string>();
/** Who is drawing each look not yet drawn (a creature's id), and who waits for it. */
const DRAWING = new Map<string, string>();
const WAITING = new Map<string, Set<() => void>>();

/** A look: what changes the drawing (not the size: an SVG scales; but whether the fine detail is drawn at it). */
export function lookKey({ species, state, size, shadow = true, effects = true }: StillAvatarProps): string {
  return `${species}|${state}|${size >= FINE_FROM ? "fine" : "plain"}|${shadow ? "shadow" : "flat"}|${effects ? "effects" : "bare"}`;
}

/** A drawn SVG's markup as an image's address: standalone (the SVG namespace on its root, and the font it was drawn in), URI-encoded. */
export function imageUri(markup: string, font: string): string {
  let svg = /^<svg[^>]*\sxmlns=/.test(markup) ? markup : markup.replace(/^<svg/, '<svg xmlns="http://www.w3.org/2000/svg"');
  if (font) svg = svg.replace(/^<svg/, `<svg font-family='${font.replace(/'/g, "")}'`);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function wake(key: string) {
  for (const each of WAITING.get(key) ?? []) each();
}

/** Take the drawing of `key` if no one has it; true when it is `id`'s. */
function claim(key: string, id: string): boolean {
  if (!DRAWING.has(key)) DRAWING.set(key, id);
  return DRAWING.get(key) === id;
}

export function StillCreature(props: StillAvatarProps) {
  const id = useId();
  const key = lookKey(props);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const images = IMAGES.get(key);
  const unkept = UNKEPT.has(key);
  const mine = !images && (unkept || claim(key, id));

  // wait for the look to be drawn; and if this one was drawing it and goes first, let the next one take it
  useEffect(() => {
    if (images) return;
    let waiting = WAITING.get(key);
    if (!waiting) WAITING.set(key, (waiting = new Set()));
    waiting.add(rerender);
    // drawn (or given up) between this one's render and now: it missed the wake, so look again
    if (IMAGES.has(key) || UNKEPT.has(key) || !DRAWING.has(key)) rerender();
    return () => {
      waiting.delete(rerender);
      if (DRAWING.get(key) === id && !IMAGES.has(key)) {
        DRAWING.delete(key);
        wake(key);
      }
    };
  }, [images, key, id]);

  if (images) return <StillFrame size={props.size} pictures={images} draw={(picture) => <Img uri={(picture as Image).uri} size={props.size} />} />;
  if (!mine) return <View style={{ width: props.size, height: props.size }} />;
  const drawn = (kept: readonly Image[] | null) => {
    if (kept) IMAGES.set(key, kept);
    else UNKEPT.add(key);
    DRAWING.delete(key);
    wake(key);
  };
  return <Drawing props={props} uid={id.replace(/[^a-zA-Z0-9]/g, "")} onDrawn={unkept ? null : drawn} />;
}

/** The first of a look: the still SVG itself, kept as images once it is in the page. */
function Drawing({ props, uid, onDrawn }: { props: StillAvatarProps; uid: string; onDrawn: ((images: readonly Image[] | null) => void) | null }) {
  const box = useRef<View>(null);
  const pictures = stillPictures(props, uid);
  // why once, as it first lands in the page: a look is kept once a session, so a later render of this one changes nothing kept
  useLayoutEffect(() => {
    if (!onDrawn) return;
    const node = box.current as unknown as HTMLElement | null;
    const svgs = node ? Array.from(node.querySelectorAll(":scope > div > div > svg")) : [];
    // not laid out as this expects: no images for this look, every creature of it draws its own SVG
    if (svgs.length !== pictures.length) return onDrawn(null);
    const font = getComputedStyle(svgs[0]).fontFamily;
    onDrawn(pictures.map((picture, i) => ({ ...picture, uri: imageUri(svgs[i].outerHTML, font) })));
  }, []);
  return (
    <View ref={box}>
      <StillFrame size={props.size} pictures={pictures} draw={(picture) => picture.svg} />
    </View>
  );
}

function Img({ uri, size }: { uri: string; size: number }) {
  return <img src={uri} width={size} height={size} alt="" draggable={false} style={{ display: "block" }} />;
}
