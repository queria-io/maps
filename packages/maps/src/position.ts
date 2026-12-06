/** A place on the map: [longitude, latitude] as in GeoJSON and MapLibre, or { lat, lng } as in Google Maps. */
export type Position = readonly [number, number] | { lat: number; lng: number };

/** The position as [longitude, latitude] */
export const lngLat = (p: Position): [number, number] => ("lat" in p ? [p.lng, p.lat] : [p[0], p[1]]);
