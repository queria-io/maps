// A search box over the map, in the manner of Google's Places Autocomplete: candidates while typing, and the map
// moves to the one chosen and drops a marker.
import type { IControl } from "maplibre-gl";
import type { Map } from "./map.js";
import { Marker } from "./marker.js";
import { fromLngLat } from "./position.js";
import { pageLanguage, searchPlaces, type Place } from "./services.js";

export type SearchBoxOptions = {
  placeholder?: string;
  /** Called with the place chosen */
  onSelect?: (place: Place) => void;
  /** Drop a marker on the place chosen. On by default. */
  marker?: boolean;
  /** The zoom the map moves to. 16 by default. */
  zoom?: number;
  /**
   * Called when a search fails. The box shows nothing to the people using the page, so show them what fits your
   * page here. The error is a `PlacesError` (with `code`, such as rate_limited or invalid_key) when the API refused.
   * Without it, the reason goes to the console.
   */
  onError?: (error: unknown) => void;
  /** Shown when nothing is found. "No results" by default (in Japanese on a Japanese page); "" shows nothing. */
  emptyText?: string;
};

/** The default words, in Japanese when the page is in Japanese and in English otherwise */
const words = () =>
  pageLanguage() === "ja"
    ? { placeholder: "場所・駅・住所を検索", empty: "見つかりませんでした" }
    : { placeholder: "Search places, stations and addresses", empty: "No results" };

const css = (el: HTMLElement, style: string): HTMLElement => {
  el.style.cssText = style;
  return el;
};

export class SearchBox implements IControl {
  readonly #options: SearchBoxOptions;
  readonly #map: Map;
  #box?: HTMLElement;
  #marker?: Marker;
  #pending?: AbortController;
  #timer?: ReturnType<typeof setTimeout>;

  constructor(map: Map, options: SearchBoxOptions = {}) {
    this.#map = map;
    this.#options = options;
  }

  onAdd(): HTMLElement {
    const box = css(document.createElement("div"), "position:relative;width:280px;font:14px/1.4 sans-serif");
    box.className = "maplibregl-ctrl";
    const input = document.createElement("input");
    input.type = "search";
    input.placeholder = this.#options.placeholder ?? words().placeholder;
    input.setAttribute("aria-label", input.placeholder);
    css(input, "box-sizing:border-box;width:100%;padding:8px 10px;border:0;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.3);font:inherit");
    const list = css(document.createElement("ul"), "display:none;position:absolute;left:0;right:0;margin:4px 0 0;padding:4px 0;list-style:none;background:#fff;border-radius:6px;box-shadow:0 1px 4px rgba(0,0,0,.3);max-height:300px;overflow:auto");
    list.setAttribute("role", "listbox");
    const note = (text: string): void => {
      const item = css(document.createElement("li"), "padding:6px 10px;color:#666");
      item.textContent = text;
      list.replaceChildren(item);
      list.style.display = "block";
    };
    const show = (places: Place[]): void => {
      list.replaceChildren(
        ...places.map((p) => {
          const item = css(document.createElement("li"), "padding:6px 10px;cursor:pointer");
          item.setAttribute("role", "option");
          const name = document.createElement("div");
          name.textContent = p.name;
          const sub = css(document.createElement("div"), "font-size:12px;color:#666");
          sub.textContent = [p.typeLabel, p.address].filter(Boolean).join(" ・ ");
          item.append(name, sub);
          item.addEventListener("mouseenter", () => (item.style.background = "#f3f0fa"));
          item.addEventListener("mouseleave", () => (item.style.background = ""));
          item.addEventListener("click", () => {
            input.value = p.name;
            list.style.display = "none";
            this.#choose(p);
          });
          return item;
        }),
      );
      list.style.display = places.length ? "block" : "none";
    };
    input.addEventListener("input", () => {
      clearTimeout(this.#timer);
      this.#pending?.abort();
      const q = input.value.trim();
      if (!q) return show([]);
      this.#timer = setTimeout(() => {
        const pending = new AbortController();
        this.#pending = pending;
        searchPlaces(q, { key: this.#map.key, signal: pending.signal, near: fromLngLat(this.#map.maplibre.getCenter()) })
          .then((places) => {
            const empty = this.#options.emptyText ?? words().empty;
            return places.length || !empty ? show(places) : note(empty);
          })
          .catch((e: unknown) => {
            if (pending.signal.aborted) return;
            show([]);
            if (this.#options.onError) this.#options.onError(e);
            else console.warn("SearchBox: the search failed", e);
          });
      }, 200);
    });
    box.append(input, list);
    this.#box = box;
    return box;
  }

  #choose(place: Place): void {
    // A search still waiting or running would open the list again over the place chosen
    clearTimeout(this.#timer);
    this.#pending?.abort();
    this.#map.maplibre.flyTo({ center: [place.longitude, place.latitude], zoom: this.#options.zoom ?? 16 });
    if (this.#options.marker !== false) {
      this.#marker?.remove();
      this.#marker = new Marker({ position: { latitude: place.latitude, longitude: place.longitude }, title: place.name, info: place.name }).addTo(this.#map);
    }
    this.#options.onSelect?.(place);
  }

  onRemove(): void {
    clearTimeout(this.#timer);
    this.#pending?.abort();
    this.#marker?.remove();
    this.#box?.remove();
  }
}
