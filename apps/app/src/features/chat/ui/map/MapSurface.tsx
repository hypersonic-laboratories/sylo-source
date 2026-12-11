/**
 * The map as an iPhone draws it: Apple's own (react-native-maps with its default provider, no key and no SDK beyond the system's). The pins are the card's views, as Markers; the
 * camera follows the pager with `animateToRegion`. The card's map takes no touch (the full-screen one pans and zooms). It never sends an address anywhere: it is only given
 * coordinates code placed, and Apple's maps fetch the area they show (the person's IP and the area are seen by Apple, as in any app that draws its map).
 */
import { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import MapView, { Marker } from "react-native-maps";
import { regionFor } from "./region";
import type { MapSurfaceProps } from "./surface";

export function MapSurface({ view, points, anchor, scheme, interactive, width, height, renderPin, renderAnchor, onReady }: MapSurfaceProps) {
  const ref = useRef<MapView>(null);
  useEffect(() => {
    ref.current?.animateToRegion(regionFor(view, width, height), 350);
  }, [view, width, height]);
  return (
    <View style={[styles.fill, { width, height }]}>
      <MapView
        ref={ref}
        style={styles.fill}
        initialRegion={regionFor(view, width, height)}
        userInterfaceStyle={scheme}
        scrollEnabled={interactive}
        zoomEnabled={interactive}
        rotateEnabled={false}
        pitchEnabled={false}
        showsPointsOfInterests={false}
        showsCompass={false}
        toolbarEnabled={false}
        onMapReady={onReady}
      >
        {points.map((point) => (
          <Marker
            key={point.index}
            coordinate={{ latitude: point.at.lat, longitude: point.at.lng }}
            anchor={{ x: 0.5, y: 1 }}
            tracksViewChanges={false}
            zIndex={point.index}
          >
            {renderPin(point.index)}
          </Marker>
        ))}
        {anchor === undefined ? null : (
          <Marker coordinate={{ latitude: anchor.lat, longitude: anchor.lng }} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={false}>
            {renderAnchor()}
          </Marker>
        )}
      </MapView>
    </View>
  );
}

const styles = StyleSheet.create({ fill: { overflow: "hidden" } });
