// @vitest-environment happy-dom
import { places } from "@queria-io/client/places";
import { placeDetails } from "./services.js";
import { describe, expect, it } from "vitest";
import { styleUrl } from "./map.js";
import { formatHours, placeCard, PoiPanel } from "./poi.js";

describe("styleUrl with the poi layer", () => {
  it("asks for the groups only with the poi layer", () => {
    expect(styleUrl("light", undefined, ["poi"], ["food", "medical"])).toBe("https://maps.queria.io/v1/styles/light.json?layers=poi&poi=food%2Cmedical");
    expect(styleUrl("light", undefined, ["zoning"], ["food"])).toBe("https://maps.queria.io/v1/styles/light.json?layers=zoning");
  });
});

describe("placeCard", () => {
  it("shows brand and opening hours from the places client", async () => {
    const api = places({
      key: "qa_test",
      fetch: async () => Response.json({ place: { name: "東京駅前店", brand: "Example", opening_hours: "07:00-21:00" } }),
    });
    const { place } = await placeDetails(api, "shop");
    const card = placeCard(place);
    expect(card.textContent).toContain("Example");
    expect(card.textContent).toContain("07:00-21:00");
  });

  it("shows the details it has, and links only to web pages and phones", () => {
    const card = placeCard({ name: "東京駅前店", typeLabel: "コンビニ", phone: "03-1234-5678", websites: ["javascript:alert(1)"] });
    expect(card.textContent).toContain("東京駅前店");
    expect(card.textContent).toContain("コンビニ");
    expect(card.querySelector('a[href^="tel:"]')?.getAttribute("href")).toBe("tel:0312345678");
    expect([...card.querySelectorAll("a")].some((a) => a.getAttribute("href")?.startsWith("javascript:"))).toBe(false);
  });
});

describe("formatHours", () => {
  it("puts the OpenStreetMap format in Japanese words on a Japanese page", () => {
    expect(formatHours("Mo-Fr 09:00-18:00; Sa,PH off", true)).toBe("月-金 09:00-18:00、土,祝 休み");
    expect(formatHours("24/7", true)).toBe("24 時間営業");
    expect(formatHours("24/7", false)).toBe("Open 24 hours");
  });
});

describe("PoiPanel", () => {
  it("shows one place at a time on the left of a wide map, and closes", () => {
    const map = document.createElement("div");
    Object.defineProperty(map, "clientWidth", { value: 900 });
    const panel = new PoiPanel(map);
    panel.open(placeCard({ name: "A" }));
    panel.open(placeCard({ name: "B" }));
    expect(panel.element.textContent).toContain("B");
    expect(panel.element.textContent).not.toContain("A");
    expect(panel.element.style.width).toBe("320px");
    panel.close();
    expect(panel.element.style.display).toBe("none");
  });

  it("is a sheet from the bottom on a narrow map", () => {
    const map = document.createElement("div");
    Object.defineProperty(map, "clientWidth", { value: 400 });
    expect(new PoiPanel(map).open(placeCard({ name: "A" })).element.style.bottom).toBe("0px");
  });
});
