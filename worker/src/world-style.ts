import type { Overlay } from "./layers";
import { domesticStyle, type StyleTileset, type PoiGroup } from "./style";
import type {
  ExpressionSpecification,
  LayerSpecification,
  LineLayerSpecification,
  StyleSpecification,
  SymbolLayerSpecification,
} from "@maplibre/maplibre-gl-style-spec";

const palettes = {
  asagi: {
    land: "#f6f5ef",
    water: "#a5d8df",
    river: "#80c3d2",
    casing: "#d2d0c7",
    main: "#fffdf8",
    motor: "#f4c27b",
    border: "#799795",
    ink: "#163845",
    minor: "#4c656a",
    station: "#14665e",
    halo: "#fffefa",
    roadText: "#675d50",
  },
  konjo: {
    land: "#182b38",
    water: "#081a29",
    river: "#0d1d2f",
    casing: "#152331",
    main: "#647d88",
    motor: "#d3995f",
    border: "#80a29f",
    ink: "#f0f7f4",
    minor: "#bfd0d2",
    station: "#73e0c6",
    halo: "#172835",
    roadText: "#ffdfbe",
  },
};

export const worldAttribution =
  '<a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a> · <a href="https://opendatacommons.org/licenses/odbl/1-0/" target="_blank" rel="noreferrer">ODbL 1.0</a> · <a href="https://protomaps.com" target="_blank" rel="noreferrer">Protomaps</a> · Natural Earth';

const kind = (...names: string[]): ExpressionSpecification => [
  "in",
  ["get", "kind"],
  ["literal", names],
];
const ramp = (...stops: number[]): ExpressionSpecification => [
  "interpolate",
  ["linear"],
  ["zoom"],
  ...stops,
];

export type WorldTheme = keyof typeof palettes;
export type WorldLanguage = "ja" | "en" | "local";

function label(lang: WorldLanguage): ExpressionSpecification {
  const name: ExpressionSpecification = ["get", "name"];
  const en: ExpressionSpecification = ["get", "name:en"];
  if (lang === "local") return name;
  if (lang === "en") return ["coalesce", en, name];
  // In Japan the local name often contains the Japanese spelling without a
  // separate name:ja. Skip empty strings as well as missing translations.
  const ja: ExpressionSpecification = ["get", "name:ja"];
  return [
    "case",
    ["!=", ["coalesce", ja, ""], ""],
    ja,
    ["!=", ["coalesce", name, ""], ""],
    name,
    ["coalesce", en, ""],
  ];
}

/** Both palettes use the same Atlas pair. MapLibre GL JS 6 draws text with local fonts. */
export function worldStyle(
  theme: WorldTheme,
  lang: WorldLanguage,
  tiles: string,
  origin: string,
  tilesets?: ReadonlyMap<string, StyleTileset>,
  overlays: readonly Overlay[] = [],
  poiGroups: readonly PoiGroup[] = [],
): StyleSpecification {
  const c = palettes[theme];
  const dark = theme === "konjo";
  const jp =
    tilesets && domesticStyle(dark ? "dark" : "light", tilesets, origin, overlays, poiGroups);
  const supplemental = jp?.layers ?? [];
  for (const l of supplemental) {
    if (l.id === "queria-building" && l.type === "fill")
      l.paint = {
        "fill-color": dark ? "#395363" : "#ddd9cf",
        "fill-opacity": 0.84,
        "fill-outline-color": dark ? "#456273" : "#cac7bf",
      };
    if (dark && l.type === "line" && l.id.startsWith("roads_"))
      l.paint = {
        ...l.paint,
        "line-color": l.id.endsWith("casing")
          ? "#122835"
          : l.id === "roads_rail"
            ? "#9caeba"
            : l.id.includes("other")
              ? "#456170"
              : "#506e7f",
      };
    if (l.type === "symbol" && l.layout?.["text-field"]) {
      if (!["address_label", "roads_shields"].includes(l.id)) l.layout["text-field"] = label(lang);
      if (dark)
        l.paint = {
          ...l.paint,
          "text-color":
            l.id === "queria-landmark-station"
              ? "#8cdcff"
              : l.id === "pois"
                ? "#ade4d1"
                : l.id === "queria-landmark"
                  ? "#ebdefa"
                  : "#d3e0e5",
          "text-halo-color": "#112635",
          "text-halo-width": 1.5,
        };
    }
  }
  const layers: LayerSpecification[] = [
    { id: "paper", type: "background", paint: { "background-color": c.land } },
    {
      id: "water",
      type: "fill",
      source: "protomaps",
      "source-layer": "water",
      filter: ["==", ["geometry-type"], "Polygon"],
      paint: { "fill-color": c.water },
    },
  ];

  function line(
    id: string,
    sourceLayer: string,
    filter: ExpressionSpecification,
    paint: LineLayerSpecification["paint"],
    minzoom = 0,
  ) {
    layers.push({
      id,
      type: "line",
      source: "protomaps",
      "source-layer": sourceLayer,
      filter,
      minzoom,
      layout: { "line-join": "round", "line-cap": "round" },
      paint,
    });
  }
  line("waterway", "water", kind("river"), {
    "line-color": c.river,
    "line-width": ramp(5, 0.4, 12, 1.2, 15, 2.6),
  });
  layers.push(
    ...supplemental.filter((l) => l.type !== "symbol" && !l.id.startsWith("queria-parcel")),
  );
  const roads = [
    ["major_road", c.main, 3.8, 7],
    ["highway", c.motor, 4.3, 5],
  ] as const;
  // Draw both casings before the center strokes to keep intersections open.
  for (const casing of [true, false]) {
    const pad = casing ? 1 : 0;
    for (const [id, color, width, minzoom] of roads) {
      line(
        id + (casing ? "-casing" : ""),
        "roads",
        kind(id),
        {
          "line-color": casing ? c.casing : color,
          "line-width": ramp(
            5,
            0.2,
            10,
            width * 0.31 + pad * 0.45,
            14,
            width + pad,
            16,
            width * 2 + pad,
            18,
            (id === "major_road" ? 18 : 21) + 2 * pad,
          ),
        },
        minzoom,
      );
    }
  }
  for (const disputed of [false, true]) {
    line(
      disputed ? "border-disputed" : "border",
      "boundaries",
      ["all", ["has", "kind_detail"], ["==", ["boolean", ["get", "disputed"], false], disputed]],
      {
        "line-color": c.border,
        "line-width": ["case", ["<=", ["to-number", ["get", "kind_detail"], 9], 2], 1.25, 0.6],
        "line-opacity": 0.75,
        ...(disputed ? { "line-dasharray": [3, 3] } : {}),
      },
    );
  }

  layers.push(...supplemental.filter((l) => l.id.startsWith("queria-parcel")));
  if (jp?.sources["queria-city"]) {
    for (const [i, area] of ["small_area", "city", "prefecture"].entries()) {
      layers.push({
        id: "detail-" + area,
        type: "line",
        source: "queria-" + area,
        "source-layer": area,
        minzoom: 15,
        paint: {
          "line-color": (dark
            ? ["#baa0da", "#f6b4ff", "#f9b3cc"]
            : ["#84549c", "#853780", "#981a58"])[i],
          "line-opacity": i === 0 ? 0.62 : 0.86,
          "line-width": [0.95, 1.7, 2.3][i],
          "line-dasharray": i === 0 ? [3, 3] : [6, 2],
        },
      });
    }
  }
  if (jp) layers.push(...jp.overlays);
  layers.push({ id: "queria-data", type: "background", layout: { visibility: "none" } });
  layers.push(
    ...supplemental.filter((l) => l.type === "symbol" && !l.id.startsWith("queria-landmark")),
  );
  const field = label(lang);
  function text(
    id: string,
    sourceLayer: string,
    filter: ExpressionSpecification,
    size: number | ExpressionSpecification,
    color: string,
    minzoom: number,
    padding: number,
    bold = false,
    extra: SymbolLayerSpecification["layout"] = {},
  ) {
    layers.push({
      id,
      type: "symbol",
      source: "protomaps",
      "source-layer": sourceLayer,
      filter: ["all", lang === "ja" ? ["!=", field, ""] : ["has", "name"], filter],
      minzoom,
      paint: {
        "text-color": color,
        "text-halo-color": c.halo,
        "text-halo-width": bold ? 1.9 : 1.4,
        "text-halo-blur": 0.5,
      },
      layout: {
        "text-field": field,
        "text-font": [
          ...(bold ? ["Avenir Next Bold"] : []),
          "Avenir Next",
          "Hiragino Sans",
          "Yu Gothic",
        ],
        "text-size": size,
        "text-padding": padding,
        "text-max-width": 9,
        "symbol-sort-key": ["to-number", ["get", "sort_key"], 9999999],
        ...extra,
      },
    });
  }
  // Later symbol layers have priority when labels overlap.
  text("road-names", "roads", kind("major_road", "highway"), 11, c.roadText, 13, 5, false, {
    "symbol-placement": "line",
    "symbol-spacing": 350,
    "text-max-angle": 25,
    "text-rotation-alignment": "map",
    "text-pitch-alignment": "viewport",
  });
  text("districts", "places", kind("neighbourhood"), ramp(12, 11, 15, 13), c.minor, 12, 12);
  text(
    "quarters",
    "places",
    kind("macrohood", "borough"),
    ramp(10, 11, 14, 14),
    c.ink,
    10,
    10,
    true,
  );
  text("stations", "pois", kind("station"), 12, c.station, 12, 25, true, {
    "text-anchor": "top",
    "text-radial-offset": 0.45,
    "text-max-width": 8,
  });
  text("regions", "places", kind("region"), 13, c.minor, 4, 15);
  text(
    "localities",
    "places",
    ["all", kind("locality"), ["<=", ["to-number", ["get", "min_zoom"], 0], ["+", ["zoom"], 1]]],
    ["step", ["to-number", ["get", "population_rank"], 0], 12, 7, 14, 11, 16, 14, 19],
    c.ink,
    2,
    10,
    true,
  );
  text("countries", "places", kind("country"), ramp(1, 13, 5, 18), c.ink, 0, 12, true, {
    "text-letter-spacing": 0.08,
  });

  layers.push(...supplemental.filter((l) => l.id.startsWith("queria-landmark")));
  return {
    version: 8,
    ...(jp ? { sprite: jp.sprite, metadata: jp.metadata } : {}),
    name: theme === "asagi" ? "Asagi" : "Konjo",
    sources: {
      ...jp?.sources,
      protomaps: {
        type: "vector",
        tiles: [tiles],
        minzoom: 0,
        maxzoom: 14,
        attribution: worldAttribution,
      },
    },
    layers,
  };
}
