import type { MapView } from "./model";

/** The region (Apple's and Google's own way to say what a map shows) a view of `width` by `height` is: its span in degrees, from the 256 px tile it is measured in. */
export function regionFor(
  view: MapView,
  width: number,
  height: number,
): { latitude: number; longitude: number; latitudeDelta: number; longitudeDelta: number } {
  const longitudeDelta = (width / (256 * 2 ** view.zoom)) * 360;
  const latitudeDelta = (height / (256 * 2 ** view.zoom)) * 360 * Math.cos((view.center.lat * Math.PI) / 180);
  return { latitude: view.center.lat, longitude: view.center.lng, latitudeDelta, longitudeDelta };
}
