/**
 * The map in a browser and the desktop app: maplibre-gl on our own style and tiles (`styleUrl`, served by the edge's origin, so the page's policy needs no new address). The pins are the
 * card's views, laid over the canvas where the map projects each point, so they are the same views as on a phone. The card's map takes no touch (the full-screen one pans and zooms);
 * the camera eases to the pager's choice.
 */
import "maplibre-gl/dist/maplibre-gl.css";
import type { Map as GlMap } from "maplibre-gl";
import { createElement, useEffect, useRef, useState } from "react";
import { View } from "react-native";
import { sheet } from "@/boot/sheets";
import { ANCHOR_SIZE, PIN_HEIGHT, PIN_WIDTH } from "./Pins";
import type { MapSurfaceProps } from "./surface";

export function MapSurface({ view, points, anchor, styleUrl, interactive, width, height, renderPin, renderAnchor, onReady }: MapSurfaceProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const map = useRef<GlMap | null>(null);
  const [, redraw] = useState(0);
  const first = useRef(view);
  useEffect(() => {
    let dead = false;
    let made: GlMap | undefined;
    // its sheet is not in the page's <head> (scripts/web-preload.mjs): it comes with the code, and the map is made once both are in
    void Promise.all([import("maplibre-gl"), sheet("maplibre-gl")]).then(([gl]) => {
      if (dead || host.current === null) return;
      made = new gl.Map({
        container: host.current,
        style: styleUrl,
        center: [first.current.center.lng, first.current.center.lat],
        // maplibre's world is 512 px at zoom 0, the pins' own maths 256: one zoom apart
        zoom: first.current.zoom - 1,
        interactive,
        attributionControl: false,
        fadeDuration: 0,
        dragRotate: false,
        pitchWithRotate: false,
      });
      map.current = made;
      made.on("move", () => redraw((n) => n + 1));
      made.once("idle", () => {
        redraw((n) => n + 1);
        onReady?.();
      });
    });
    return () => {
      dead = true;
      made?.remove();
      map.current = null;
    };
    // a new style or a change of touch is a new map; the camera moves by easeTo below
  }, [styleUrl, interactive]);
  useEffect(() => {
    map.current?.easeTo({ center: [view.center.lng, view.center.lat], zoom: view.zoom - 1, duration: 350 });
  }, [view]);
  const place = (at: { lat: number; lng: number }): { x: number; y: number } | undefined => {
    const projected = map.current?.project([at.lng, at.lat]);
    return projected === undefined ? undefined : { x: projected.x, y: projected.y };
  };
  return (
    <View style={{ width, height, overflow: "hidden" }}>
      {createElement("div", { ref: host, style: { position: "absolute", left: 0, top: 0, width, height } })}
      {points.map((point) => {
        const at = place(point.at);
        return at === undefined ? null : (
          // the pin's foot (its bottom middle) on the point, as a marker anchored by its bottom has it
          <View key={point.index} style={{ position: "absolute", left: at.x - PIN_WIDTH / 2, top: at.y - PIN_HEIGHT }}>
            {renderPin(point.index)}
          </View>
        );
      })}
      {anchor === undefined ? null : (
        <View style={{ position: "absolute", left: (place(anchor)?.x ?? -999) - ANCHOR_SIZE / 2, top: (place(anchor)?.y ?? -999) - ANCHOR_SIZE / 2 }}>
          {renderAnchor()}
        </View>
      )}
    </View>
  );
}
