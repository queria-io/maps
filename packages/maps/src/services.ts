// Calls to Queria's APIs that the map uses: place search (places.queria.io) and routes (routes.queria.io).
// Without a key they work within the limits for anonymous use.
import { places, type Suggestion } from "@queria-io/client/places";

import { lngLat, type Position } from "./position.js";

export const PLACES_ORIGIN = "https://places.queria.io";
export const ROUTES_ORIGIN = "https://routes.queria.io";

/** A place the search found (a suggestion of places.queria.io) */
export type Place = Suggestion;

export type TravelMode = "walk" | "car";

/** A route: the line along the roads, with its time and length */
export type Route = GeoJSON.Feature<GeoJSON.LineString, { mode: TravelMode; minutes: number; distance_m: number }>;

/** The area reachable within some minutes */
export type Isochrone = GeoJSON.Feature<GeoJSON.MultiPolygon, { mode: TravelMode; minutes: number }>;

const withKey = (url: URL, key?: string): URL => {
  if (key) url.searchParams.set("key", key);
  return url;
};

const json = async <T>(res: Response): Promise<T> => {
  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(body?.error?.message ?? `${res.url}: ${res.status}`);
  }
  return res.json() as Promise<T>;
};

/** Places, stations and addresses for words being typed, nearer ones first when `near` is given */
export const searchPlaces = async (
  q: string,
  { key, signal, near }: { key?: string; signal?: AbortSignal; near?: Position } = {},
): Promise<Place[]> => {
  const at = near ? lngLat(near) : undefined;
  const query = at ? { q, latitude: at[1], longitude: at[0] } : { q };
  return (await places({ key, api: PLACES_ORIGIN }).autocomplete(query, { signal })).places;
};

/** The route through the points in order (2 to 10) */
export const findRoute = async (points: readonly Position[], { key, mode = "walk" }: { key?: string; mode?: TravelMode } = {}): Promise<Route> => {
  const res = await fetch(withKey(new URL(`${ROUTES_ORIGIN}/v1/route`), key), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ points: points.map((p) => ({ latitude: lngLat(p)[1], longitude: lngLat(p)[0] })), mode }),
  });
  return json<Route>(res);
};

/** The area from which the place can be reached within the minutes */
export const findIsochrone = async (center: Position, { key, minutes, mode = "walk" }: { key?: string; minutes: number; mode?: TravelMode }): Promise<Isochrone> => {
  const [lng, lat] = lngLat(center);
  const url = withKey(new URL(`${ROUTES_ORIGIN}/v1/isochrone`), key);
  for (const [k, v] of Object.entries({ latitude: lat, longitude: lng, minutes, mode })) url.searchParams.set(k, String(v));
  return json<Isochrone>(await fetch(url));
};
