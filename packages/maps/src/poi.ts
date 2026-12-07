// The shops and facilities of the poi layer: a click opens a card with the details from places.queria.io
import { places, type Place } from "@queria-io/client/places";
import type { MapLayerMouseEvent } from "maplibre-gl";
import type { Map } from "./map.js";
import { InfoWindow } from "./marker.js";
import { PLACES_ORIGIN } from "./services.js";

/** The groups of places in the poi layer, to show only some of them */
export const POI_GROUPS = ["food", "grocery", "retail", "medical", "care", "education", "public", "lodging", "leisure", "beauty", "finance", "auto", "services", "other"] as const;
export type PoiGroup = (typeof POI_GROUPS)[number];

export const isPoiGroup = (name: string): name is PoiGroup => (POI_GROUPS as readonly string[]).includes(name);

export type PoiOptions = {
  /** Open a card with the place's details on click. On by default. */
  card?: boolean;
  /** Called with the details of the place clicked */
  onClick?: (place: Place) => void;
  /** Called when the details cannot be read. The card then shows the name only. */
  onError?: (error: unknown) => void;
};

const el = <K extends keyof HTMLElementTagNameMap>(tag: K, style: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.style.cssText = style;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** A link that opens in a new tab, for http(s) URLs only */
const link = (href: string, text: string): HTMLElement => {
  const a = el("a", "color:#1c7ed6;text-decoration:none", text);
  if (/^https?:\/\//.test(href) || href.startsWith("tel:")) a.href = href;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
};

/** The card of a place: name, type, brand, address, phone and website */
export const placeCard = (place: Pick<Place, "name"> & Partial<Place>): HTMLElement => {
  const card = el("div", "font:13px/1.5 sans-serif;color:#222;min-width:180px");
  card.append(el("div", "font-weight:600;font-size:14px", place.name));
  const kind = [place.type_label, place.brand].filter(Boolean).join(" ・ ");
  if (kind) card.append(el("div", "color:#666;font-size:12px", kind));
  if (place.address) card.append(el("div", "margin-top:4px", place.address));
  if (place.phone) {
    const row = el("div", "");
    row.append(link(`tel:${place.phone.replace(/[^\d+]/g, "")}`, place.phone));
    card.append(row);
  }
  const site = place.websites?.[0];
  if (site) {
    const row = el("div", "overflow:hidden;text-overflow:ellipsis;white-space:nowrap");
    row.append(link(site, site.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "")));
    card.append(row);
  }
  return card;
};

/** Make the poi layer of the map clickable */
export const watchPoi = (map: Map, { card = true, onClick, onError }: PoiOptions = {}): void => {
  const api = places({ key: map.key, api: PLACES_ORIGIN });
  const m = map.maplibre;
  const layer = "queria-poi";
  m.on("mouseenter", layer, () => (m.getCanvas().style.cursor = "pointer"));
  m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = ""));
  m.on("click", layer, (e: MapLayerMouseEvent) => {
    const feature = e.features?.[0];
    const id = feature?.properties.id;
    const name = feature?.properties.name;
    if (typeof id !== "string" || typeof name !== "string") return;
    const info = card ? new InfoWindow({ content: placeCard({ name }), position: [e.lngLat.lng, e.lngLat.lat] }).open(map) : null;
    api.place(id).then(
      ({ place }) => {
        info?.setContent(placeCard(place));
        onClick?.(place);
      },
      (error: unknown) => (onError ? onError(error) : console.warn("poi: the details could not be read", error)),
    );
  });
};
