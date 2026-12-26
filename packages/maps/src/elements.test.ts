// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import { defineElements } from "./elements.js";

const { centers, pins } = vi.hoisted(() => ({ centers: [] as unknown[], pins: [] as unknown[] }));

// As MapLibre does, refuse a latitude past 90
const checked = (lngLat: [number, number]): [number, number] => {
  if (Math.abs(lngLat[1]) > 90) throw new Error("Invalid LngLat latitude value: must be between -90 and 90");
  return lngLat;
};

vi.mock("maplibre-gl", () => ({
  getVersion: () => "6.0.0",
  Map: class {
    constructor({ center }: { center: [number, number] }) { centers.push(checked(center)); }
    once() {}
    on() {}
    loaded() { return false; }
    addControl() {}
    getContainer() { return document.createElement("div"); }
    remove() {}
  },
  NavigationControl: class {},
  Popup: class { setText() {} },
  Marker: class {
    setLngLat(at: [number, number]) { pins.push(checked(at)); return this; }
    getElement() { return document.createElement("div"); }
    setPopup() {}
    addTo() {}
    remove() {}
  },
}));

beforeEach(() => {
  centers.length = 0;
  pins.length = 0;
  document.head.innerHTML = "<style>.maplibregl-map{}</style>";
  defineElements();
});

it("reads center and position as latitude,longitude", () => {
  document.body.innerHTML = '<queria-map center="35.681,139.767"><queria-marker position="35.681, 139.767"></queria-marker></queria-map>';
  expect([centers, pins]).toEqual([[[139.767, 35.681]], [[139.767, 35.681]]]);
});

it("leaves out a marker whose position cannot be read, and draws the others", () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  document.body.innerHTML = `<queria-map center="35.681,">
    <queria-marker position="139.767,35.681"></queria-marker>
    <queria-marker position=",139.767"></queria-marker>
    <queria-marker position="35.681, 139.767"></queria-marker>
  </queria-map>`;
  // The default center
  expect(centers).toEqual([[139.767, 35.681]]);
  expect(pins).toEqual([[139.767, 35.681]]);
  expect(warn).toHaveBeenCalledTimes(3);
  warn.mockRestore();
});
