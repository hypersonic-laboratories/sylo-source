/**
 * The map as an Android phone draws it: MapLibre Native on our own style and tiles (`styleUrl`, served by the edge), never Google's: the Google provider needs a billed key, pulls
 * in Play services and reports usage, which the no-telemetry rule forbids. The pins are the card's views, as Markers; the camera follows the pager with `easeTo`. The card's map takes
 * no touch (the full-screen one pans and zooms). Its zoom is of 512 px tiles, one more than the pins' own maths (./model), so it is given one less.
 *
 * A pin's tap is the Marker's `onPress`, from the map's own hit test of the pin's box, never the pin's Pressable: MapLibre moves a marker's view into a native wrapper (a ReactViewGroup
 * with no React tag) that measures as large as the whole map, so React's touch search lands on a wrapper and climbs to the map, and the Pressable never hears the tap.
 */
import { Camera, type CameraRef, Map as MapLibre, Marker } from "@maplibre/maplibre-react-native";
import { useEffect, useRef } from "react";
import { View } from "react-native";
import type { MapSurfaceProps } from "./surface";

export function MapSurface({ view, points, anchor, styleUrl, interactive, width, height, renderPin, renderAnchor, onPin, onReady }: MapSurfaceProps) {
  const camera = useRef<CameraRef>(null);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    camera.current?.easeTo({ center: [view.center.lng, view.center.lat], zoom: view.zoom - 1, duration: 350 });
  }, [view]);
  return (
    <View style={{ width, height, overflow: "hidden" }}>
      <MapLibre
        style={{ width, height }}
        mapStyle={styleUrl}
        dragPan={interactive}
        touchZoom={interactive}
        doubleTapZoom={interactive}
        doubleTapHoldZoom={interactive}
        touchRotate={false}
        touchPitch={false}
        attribution={false}
        logo={false}
        onDidFinishLoadingMap={onReady}
      >
        <Camera ref={camera} initialViewState={{ center: [view.center.lng, view.center.lat], zoom: view.zoom - 1 }} />
        {points.map((point) => (
          <Marker key={point.index} lngLat={[point.at.lng, point.at.lat]} anchor="bottom" onPress={() => onPin(point.index)}>
            {/* the tap is the Marker's: the Pressable inside takes none, so a tap that did reach it is not a second one */}
            <View pointerEvents="none">{renderPin(point.index)}</View>
          </Marker>
        ))}
        {anchor === undefined ? null : (
          <Marker lngLat={[anchor.lng, anchor.lat]} anchor="center">
            {renderAnchor()}
          </Marker>
        )}
      </MapLibre>
    </View>
  );
}
