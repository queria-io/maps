// The shops and facilities of the poi layer: a click opens a card with the details from places.queria.io
import { places, type Place } from "@queria-io/client/places";
import type { MapLayerMouseEvent } from "maplibre-gl";
import type { Map } from "./map.js";
import { InfoWindow } from "./marker.js";
import { fromLngLat } from "./position.js";
import { pageLanguage, placeDetails, PLACES_ORIGIN } from "./services.js";
import { PLACE_LAYERS } from "./features.js";

/** The groups of places in the poi layer, to show only some of them */
export const POI_GROUPS = ["food", "grocery", "retail", "medical", "care", "education", "public", "lodging", "leisure", "beauty", "finance", "auto", "services", "other", "facility"] as const;
export type PoiGroup = (typeof POI_GROUPS)[number];

export const isPoiGroup = (name: string): name is PoiGroup => (POI_GROUPS as readonly string[]).includes(name);

export type PoiOptions = {
  /**
   * Where a click shows the place's details: "popup" (default, over the place), "panel" (a side panel on the left
   * of the map, a sheet from the bottom when the map is narrow) or false (nothing; use onClick)
   */
  card?: boolean | "popup" | "panel";
  /** Build the card's content yourself, e.g. placeCard(place) plus links of your own. Called with the name only first */
  render?: (place: Pick<Place, "name"> & Partial<Place>) => HTMLElement;
  /** Called with the details of the place clicked */
  onClick?: (place: Place) => void;
  /** Called when the details cannot be read. The card then shows the name only. */
  onError?: (error: unknown) => void;
};

export const el = <K extends keyof HTMLElementTagNameMap>(tag: K, style: string, text?: string): HTMLElementTagNameMap[K] => {
  const node = document.createElement(tag);
  node.style.cssText = style;
  if (text !== undefined) node.textContent = text;
  return node;
};

/** A link for http(s) URLs, opened in a new tab, and phones. Anything else is plain text */
const link = (href: string, text: string): HTMLElement => {
  const a = el("a", "color:#1c7ed6;text-decoration:none", text);
  if (/^https?:\/\//.test(href)) {
    a.href = href;
    a.target = "_blank";
    a.rel = "noopener noreferrer";
  } else if (href.startsWith("tel:")) a.href = href;
  return a;
};

const JA_DAYS: Readonly<Record<string, string>> = { Mo: "月", Tu: "火", We: "水", Th: "木", Fr: "金", Sa: "土", Su: "日", PH: "祝" };

/** Whether the page is in Japanese, by its lang or else the browser's language */
export const isJapanese = (): boolean => pageLanguage() === "ja";

/** Opening hours in the OpenStreetMap format ("Mo-Fr 09:00-18:00; Sa off"), in Japanese words on a Japanese page */
export const formatHours = (hours: string, ja = isJapanese()): string =>
  ja
    ? hours
        .replace("24/7", "24 時間営業")
        .replace(/\b(Mo|Tu|We|Th|Fr|Sa|Su|PH)\b/g, (d) => JA_DAYS[d] ?? d)
        .replace(/\boff\b/g, "休み")
        .replace(/;\s*/g, "、")
    : hours.replace("24/7", "Open 24 hours");

/** The card of a place: name, type, brand, address, opening hours, phone and website */
export const placeCard = (place: Pick<Place, "name"> & Partial<Place>): HTMLElement => {
  const card = el("div", "font:13px/1.5 sans-serif;color:#222;min-width:180px");
  card.append(el("div", "font-weight:600;font-size:14px", place.name));
  const kind = [place.typeLabel, place.brand].filter(Boolean).join(" ・ ");
  if (kind) card.append(el("div", "color:#666;font-size:12px", kind));
  if (place.address) card.append(el("div", "margin-top:4px", place.address));
  if (place.openingHours) card.append(el("div", "", formatHours(place.openingHours)));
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

/** Below this width (px) the map shows the panel as a sheet from the bottom */
const NARROW = 600;

/** A panel over the map: on the left on a wide map, at the bottom on a narrow one. Shows one place at a time */
export class PoiPanel {
  readonly element: HTMLElement;
  private readonly body: HTMLElement;
  private last = 0;

  constructor(container: HTMLElement) {
    this.element = el("div", "position:absolute;z-index:3;background:#fff;box-shadow:0 2px 8px rgba(0,0,0,.25);overflow:auto;display:none;box-sizing:border-box;padding:14px 16px");
    this.element.setAttribute("role", "dialog");
    const close = el("button", "position:absolute;top:6px;right:8px;border:0;background:none;font-size:20px;line-height:1;cursor:pointer;color:#666", "×");
    close.setAttribute("aria-label", "Close");
    close.addEventListener("click", () => this.close());
    this.body = el("div", "");
    this.element.append(close, this.body);
    container.append(this.element);
  }

  /** Begin showing what was clicked: opens its content until another click begins. An earlier, slower answer is dropped */
  begin(): (content: HTMLElement) => void {
    const click = ++this.last;
    return (content) => {
      if (click === this.last) this.open(content);
    };
  }

  open(content: HTMLElement): this {
    const narrow = (this.element.parentElement?.clientWidth ?? NARROW) < NARROW;
    Object.assign(
      this.element.style,
      narrow
        ? { left: "0", right: "0", top: "auto", bottom: "0", width: "auto", maxHeight: "50%", borderRadius: "12px 12px 0 0" }
        : { left: "10px", right: "auto", top: "10px", bottom: "auto", width: "320px", maxHeight: "calc(100% - 20px)", borderRadius: "8px" },
      { display: "block" },
    );
    content.style.fontSize = "14px";
    this.body.replaceChildren(content);
    return this;
  }

  close(): void {
    this.element.style.display = "none";
  }
}

/** Make the places of the map clickable: the stations and public buildings of the basemap and the poi layer. `card: "panel"` opens in `panel` */
export const watchPoi = (map: Map, { card = true, render = placeCard, onClick, onError }: PoiOptions, panel: PoiPanel | null): void => {
  const api = places({ key: map.key, api: PLACES_ORIGIN });
  const m = map.maplibre;
  // The icons and their names are one layer. Layers the style does not have are left out by MapLibre
  const layers = [...PLACE_LAYERS];
  // Only the last click's details are shown and passed on: an earlier, slower answer is dropped
  let last = 0;
  m.on("mouseenter", layers, () => (m.getCanvas().style.cursor = "pointer"));
  m.on("mouseleave", layers, () => (m.getCanvas().style.cursor = ""));
  m.on("click", layers, (e: MapLayerMouseEvent) => {
    const feature = e.features?.[0];
    const id = feature?.properties.id;
    const name = feature?.properties.name;
    if (typeof id !== "string" || typeof name !== "string") return;
    const click = ++last;
    const first = render({ name });
    const show = card === "panel" ? panel?.begin() : undefined;
    show?.(first);
    const info = card && card !== "panel" ? new InfoWindow({ content: first, position: fromLngLat(e.lngLat), offset: 8 }).open(map) : null;
    placeDetails(api, id, onClick !== undefined || render !== placeCard).then(
      ({ place }) => {
        if (click !== last) return;
        show?.(render(place));
        info?.setContent(render(place));
        onClick?.(place);
      },
      (error: unknown) => (onError ? onError(error) : console.warn("poi: the details could not be read", error)),
    );
  });
};
