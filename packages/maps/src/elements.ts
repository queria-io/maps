// HTML elements for a map without writing code, in the manner of Google's <gmp-map>:
//
//   <script type="module" src="https://cdn.jsdelivr.net/npm/@queria-io/maps/dist/queria-maps.js"></script>
//   <queria-map center="35.681,139.767" zoom="14" search>
//     <queria-marker position="35.681,139.767" title="東京駅">東京駅の丸の内口</queria-marker>
//   </queria-map>
//
// Attributes of queria-map: key, center ("latitude,longitude"), zoom, map-style (light, dark, photo, auto; changing it
// changes the style and keeps the markers and what was drawn), loading ("lazy": make the map only once the page is
// scrolled near it, as an img's loading), layers (public data to lay
// over, such as "zoning,flood"), search (a search box), click (what a click on the ground opens: "profile" for what
// Queria knows of the point and its area, "nearby" for the places around it).
// A queria-marker's text is opened on click.
import { isClickAction } from "./click.js";
import { isPublicLayer, Map, type MapStyle } from "./map.js";
import { Marker } from "./marker.js";
import type { Position } from "./position.js";
import { isPoiGroup } from "./poi.js";
import { SearchBox } from "./search.js";

/** Resolves once the element comes within the margin of the viewport: for maps far down a page, made only when needed */
export const nearViewport = (element: Element, rootMargin = "400px"): Promise<void> =>
  new Promise((resolve) => {
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        resolve();
      },
      { rootMargin },
    );
    observer.observe(element);
  });

/** "latitude,longitude". One that cannot be read, such as a longitude first (past 90), is reported and left out */
const position = (text: string | null): Position | undefined => {
  if (!text) return undefined;
  // An empty part is not 0: Number("") would be
  const [latitude, longitude] = text.split(",").map((part) => (part.trim() === "" ? Number.NaN : Number(part)));
  if (Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) return { latitude, longitude };
  console.warn(`queria-map: "${text}" is not "latitude,longitude"`);
  return undefined;
};

/** A server that renders a page has no HTMLElement: the package loads there too, for its Map and functions */
const ElementBase = globalThis.HTMLElement ?? class {};

export class QueriaMapElement extends ElementBase {
  static observedAttributes = ["map-style"];
  map?: Map;
  #container?: HTMLElement;

  attributeChangedCallback(name: string, previous: string | null, value: string | null): void {
    if (name === "map-style" && previous !== value) this.map?.setStyle(value ?? "light");
  }

  async connectedCallback(): Promise<void> {
    if (this.map || this.#container) return;
    if (!this.style.display) this.style.display = "block";
    if (!this.style.height) this.style.height = "400px";
    this.style.position ||= "relative";
    const container = document.createElement("div");
    container.style.cssText = "position:absolute;inset:0";
    this.append(container);
    this.#container = container;
    if (this.getAttribute("loading") === "lazy") await nearViewport(this);
    // Taken off the page while waiting
    if (this.#container !== container) return;
    const zoom = Number(this.getAttribute("zoom"));
    const click = this.getAttribute("click") ?? "";
    this.map = new Map(container, {
      key: this.getAttribute("key") ?? undefined,
      center: position(this.getAttribute("center")),
      zoom: Number.isFinite(zoom) && this.hasAttribute("zoom") ? zoom : undefined,
      style: (this.getAttribute("map-style") as MapStyle | null) ?? undefined,
      layers: (this.getAttribute("layers") ?? "").split(",").map((n) => n.trim()).filter(isPublicLayer),
      click: isClickAction(click) ? click : undefined,
      poi: { groups: (this.getAttribute("poi") ?? "").split(",").map((n) => n.trim()).filter(isPoiGroup), card: this.getAttribute("poi-card") === "panel" ? "panel" : "popup" },
    });
    if (this.hasAttribute("search")) this.map.addControl(new SearchBox(this.map), "top-left");
    // Markers defined before the map attach here; the others attach themselves when they connect
    for (const child of this.querySelectorAll("queria-marker")) if (child instanceof QueriaMarkerElement) child.attach(this.map);
  }

  disconnectedCallback(): void {
    this.map?.remove();
    this.map = undefined;
    // A map moved in the page is made again in a new container
    this.#container?.remove();
    this.#container = undefined;
  }
}

export class QueriaMarkerElement extends ElementBase {
  marker?: Marker;

  connectedCallback(): void {
    this.style.display = "none";
    const map = this.closest("queria-map") as QueriaMapElement | null;
    if (map?.map) this.attach(map.map);
  }

  /** Put the marker on the map, once */
  attach(map: Map): void {
    const at = position(this.getAttribute("position"));
    if (this.marker || !at) return;
    const text = this.textContent?.trim();
    this.marker = new Marker({
      position: at,
      title: this.getAttribute("title") ?? undefined,
      color: this.getAttribute("color") ?? undefined,
      info: text || undefined,
    }).addTo(map);
  }

  disconnectedCallback(): void {
    this.marker?.remove();
    this.marker = undefined;
  }
}

/** Define queria-map and queria-marker, unless the page has them already */
export const defineElements = (): void => {
  if (!customElements.get("queria-marker")) customElements.define("queria-marker", QueriaMarkerElement);
  if (!customElements.get("queria-map")) customElements.define("queria-map", QueriaMapElement);
};
