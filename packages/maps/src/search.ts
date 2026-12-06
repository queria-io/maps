// A search box over the map, in the manner of Google's Places Autocomplete: candidates while typing, and the map
// moves to the one chosen and drops a marker.
import { PlacesError } from "@queria-io/client/places";
import type { IControl } from "maplibre-gl";
import type { Map } from "./map.js";
import { Marker } from "./marker.js";
import { searchPlaces, type Place } from "./services.js";

export type SearchBoxOptions = {
  placeholder?: string;
  /** Called with the place chosen */
  onSelect?: (place: Place) => void;
  /** Drop a marker on the place chosen. On by default. */
  marker?: boolean;
  /** The zoom the map moves to. 16 by default. */
  zoom?: number;
  /** Called when a search fails, after the box has shown why. The error is a `PlacesError` when the API refused. */
  onError?: (error: unknown) => void;
};

const REFUSED: Readonly<Record<string, string>> = {
  rate_limited: "検索の回数の上限に達しました。しばらく待ってからお試しください",
  invalid_key: "API キーが使えません",
  key_suspended: "API キーが止められています",
  origin_not_allowed: "このページのドメインは API キーに登録されていません",
};

/** What the search box says when a search fails */
export const searchErrorMessage = (error: unknown): string =>
  error instanceof PlacesError
    ? (REFUSED[error.code] ?? "検索できませんでした。しばらく待ってからお試しください")
    : "検索できませんでした。通信を確認してください";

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
    input.placeholder = this.#options.placeholder ?? "場所・駅・住所を検索";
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
          sub.textContent = [p.type_label, p.address].filter(Boolean).join(" ・ ");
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
        searchPlaces(q, { key: this.#map.key, signal: pending.signal, near: this.#map.maplibre.getCenter().toArray() })
          .then((places) => (places.length ? show(places) : note("見つかりませんでした")))
          .catch((e: unknown) => {
            if (pending.signal.aborted) return;
            note(searchErrorMessage(e));
            this.#options.onError?.(e);
          });
      }, 200);
    });
    box.append(input, list);
    this.#box = box;
    return box;
  }

  #choose(place: Place): void {
    this.#map.maplibre.flyTo({ center: [place.lng, place.lat], zoom: this.#options.zoom ?? 16 });
    if (this.#options.marker !== false) {
      this.#marker?.remove();
      this.#marker = new Marker({ position: [place.lng, place.lat], title: place.name, info: place.name }).addTo(this.#map);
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
