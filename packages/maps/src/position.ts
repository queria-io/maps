/** A place on the map */
export type Position = { latitude: number; longitude: number };

/** The position as [longitude, latitude], for MapLibre and GeoJSON */
export const lngLat = (p: Position): [number, number] => [p.longitude, p.latitude];

/** The position of MapLibre's { lng, lat } */
export const fromLngLat = ({ lng, lat }: { lng: number; lat: number }): Position => ({ latitude: lat, longitude: lng });
