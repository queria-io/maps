// What a click on the ground (not on a place) does: open the profile of the point, list the places around it, or
// hand the IDs there to a function. A click on a place always opens the place's card (poi.ts)
import { places } from "@queria-io/client/places";
import type { MapMouseEvent } from "maplibre-gl";
import { addAreaLayers, featuresAtPixel, PLACE_LAYERS, type MapFeatures } from "./features.js";
import type { Map } from "./map.js";
import { el, isJapanese, placeCard, PoiPanel } from "./poi.js";
import { profileCard, readProfile } from "./profile.js";
import { fromLngLat, type Position } from "./position.js";
import { type Near, nearbyPlaces, placeDetails, PLACES_ORIGIN } from "./services.js";

/**
 * "profile": what Queria knows of the point and its small area (profile.queria.io, three answers a click).
 * "nearby": the places around the point, nearest first (places.queria.io). A function: the IDs there
 */
export type ClickAction = "profile" | "nearby" | ((features: MapFeatures, at: Position) => void);

export const isClickAction = (name: string): name is "profile" | "nearby" => name === "profile" || name === "nearby";

/** How far around the point nearby looks (m), and how many places it lists */
const NEARBY_RADIUS = 300;
const NEARBY_COUNT = 10;

/** The list of places around a point: name, type and distance. A click on one calls `open` with it */
export const nearbyList = (list: readonly Near[] | null, open: (place: Near) => void, { failed = false, ja = isJapanese() } = {}): HTMLElement => {
  const box = el("div", "font:13px/1.5 sans-serif;color:#222;min-width:220px");
  if (!list) {
    box.append(el("div", "color:#666", failed ? (ja ? "読み込めませんでした" : "Could not be read") : ja ? "読み込み中…" : "Loading…"));
    return box;
  }
  box.append(el("div", "font-weight:600;font-size:14px;margin-bottom:4px", ja ? "この周りの場所" : "Places around here"));
  if (list.length === 0) box.append(el("div", "color:#666", ja ? `${NEARBY_RADIUS} m 以内に場所はありません` : `No places within ${NEARBY_RADIUS} m`));
  box.append(
    ...list.map((p) => {
      const row = el("button", "display:block;width:100%;text-align:left;border:0;border-top:1px solid #eee;background:none;padding:6px 0;cursor:pointer;font:inherit;color:inherit");
      row.append(el("div", "font-weight:500", p.name), el("div", "color:#666;font-size:12px", `${p.typeLabel} ・ ${p.distance} m`));
      row.addEventListener("click", () => open(p));
      return row;
    }),
  );
  return box;
};

/** Do the action where the ground is clicked. Errors of the APIs go to onError, or else to the console */
export const watchClick = (map: Map, action: ClickAction, onError?: (error: unknown) => void): void => {
  const m = map.maplibre;
  m.once("load", () => addAreaLayers(m));
  const panel = typeof action === "string" ? new PoiPanel(m.getContainer()) : null;
  const api = places({ key: map.key, api: PLACES_ORIGIN });
  const fail = (error: unknown) => (onError ? onError(error) : console.warn(`${String(action)}: could not be read`, error));
  // Only the last click's answer is shown: an earlier, slower answer is dropped
  let last = 0;
  m.on("click", (e: MapMouseEvent) => {
    const placeLayers = PLACE_LAYERS.filter((id) => m.getLayer(id));
    // A click on a place opens its own card
    if (placeLayers.length > 0 && m.queryRenderedFeatures(e.point, { layers: placeLayers }).length > 0) return;
    const at = fromLngLat(e.lngLat);
    const features = featuresAtPixel(m, e.point);
    if (typeof action === "function") return action(features, at);
    if (!panel) return;
    const click = ++last;
    const show = (content: HTMLElement) => click === last && panel.open(content);
    if (action === "profile") {
      show(profileCard(null));
      readProfile(at, { area: features.areas.small_area ?? null, city: features.areas.city ?? null }, map.key).then(
        (profile) => show(profileCard(profile)),
        (error: unknown) => {
          show(profileCard(null, { failed: true }));
          fail(error);
        },
      );
      return;
    }
    const open = (p: Near) => {
      const mine = ++last;
      panel.open(placeCard(p));
      if (p.placeId) placeDetails(api, p.placeId).then(({ place }) => mine === last && panel.open(placeCard(place)), fail);
    };
    show(nearbyList(null, open));
    nearbyPlaces(api, { latitude: at.latitude, longitude: at.longitude, radius: NEARBY_RADIUS }).then(
      // Stations and shops and facilities: not the towns and areas the point is in
      (found) => show(nearbyList(found.filter((p) => p.kind === "poi" || p.kind === "station").slice(0, NEARBY_COUNT), open)),
      (error: unknown) => {
        show(nearbyList(null, open, { failed: true }));
        fail(error);
      },
    );
  });
};
