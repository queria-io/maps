// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { styleUrl } from "./map.js";
import { placeCard } from "./poi.js";

describe("styleUrl with the poi layer", () => {
  it("asks for the groups only with the poi layer", () => {
    expect(styleUrl("light", undefined, ["poi"], ["food", "medical"])).toBe("https://maps.queria.io/v1/styles/light.json?layers=poi&poi=food%2Cmedical");
    expect(styleUrl("light", undefined, ["zoning"], ["food"])).toBe("https://maps.queria.io/v1/styles/light.json?layers=zoning");
  });
});

describe("placeCard", () => {
  it("shows the details it has, and links only to web pages and phones", () => {
    const card = placeCard({ name: "東京駅前店", type_label: "コンビニ", phone: "03-1234-5678", websites: ["javascript:alert(1)"] });
    expect(card.textContent).toContain("東京駅前店");
    expect(card.textContent).toContain("コンビニ");
    expect(card.querySelector('a[href^="tel:"]')?.getAttribute("href")).toBe("tel:0312345678");
    expect([...card.querySelectorAll("a")].some((a) => a.getAttribute("href")?.startsWith("javascript:"))).toBe(false);
  });
});
