// Pins and popups, in the manner of Google Maps' Marker and InfoWindow
import maplibregl, { type Marker as MapLibreMarker, type Popup } from "maplibre-gl";
import type { Map } from "./map.js";
import { lngLat, type Position } from "./position.js";

export type InfoWindowOptions = {
  /** Text, or an element for richer content. Text is shown as it is, not as HTML. */
  content: string | HTMLElement;
  position?: Position;
  /** Pixels between the position and the window's tip. 24 by default, to clear a marker's pin */
  offset?: number;
};

export class InfoWindow {
  readonly popup: Popup;

  constructor({ content, position, offset = 24 }: InfoWindowOptions) {
    this.popup = new maplibregl.Popup({ offset, maxWidth: "280px" });
    this.setContent(content);
    if (position) this.popup.setLngLat(lngLat(position));
  }

  setContent(content: string | HTMLElement): this {
    if (typeof content === "string") this.popup.setText(content);
    else this.popup.setDOMContent(content);
    return this;
  }

  /** Open over a marker, or at the position given when it was made */
  open(map: Map, anchor?: Marker): this {
    if (anchor) {
      // togglePopup would close a popup that is open already
      anchor.marker.setPopup(this.popup);
      if (!this.popup.isOpen()) anchor.marker.togglePopup();
    }
    else this.popup.addTo(map.maplibre);
    return this;
  }

  close(): void {
    this.popup.remove();
  }
}

export type MarkerOptions = {
  position: Position;
  /** Shown on hover */
  title?: string;
  color?: string;
  /** Opened on click */
  info?: string | HTMLElement | InfoWindow;
  draggable?: boolean;
};

export class Marker {
  readonly marker: MapLibreMarker;

  constructor({ position, title, color = "#7846be", info, draggable = false }: MarkerOptions) {
    this.marker = new maplibregl.Marker({ color, draggable }).setLngLat(lngLat(position));
    if (title) this.marker.getElement().title = title;
    if (info) this.marker.setPopup((info instanceof InfoWindow ? info : new InfoWindow({ content: info })).popup);
  }

  addTo(map: Map): this {
    this.marker.addTo(map.maplibre);
    return this;
  }

  getPosition(): [number, number] {
    const { lng, lat } = this.marker.getLngLat();
    return [lng, lat];
  }

  setPosition(position: Position): this {
    this.marker.setLngLat(lngLat(position));
    return this;
  }

  /** Call back when a dragged marker is dropped */
  onDragEnd(callback: (position: [number, number]) => void): this {
    this.marker.on("dragend", () => callback(this.getPosition()));
    return this;
  }

  remove(): void {
    this.marker.remove();
  }
}
