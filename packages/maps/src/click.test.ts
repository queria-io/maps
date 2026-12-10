// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { isClickAction, nearbyList } from "./click.js";

const near = (name: string, distance_m: number) => ({
  place_id: name, name, address: null, kind: "poi" as const, type: "cafe", type_label: "カフェ", lat: 35.67, lng: 139.75, distance_m,
});

describe("nearbyList", () => {
  it("lists the places with their type and distance, and opens the one clicked", () => {
    const opened: string[] = [];
    const list = nearbyList([near("A", 37), near("B", 55)], (p) => opened.push(p.name), { ja: true });
    expect(list.textContent).toContain("カフェ ・ 37 m");
    list.querySelectorAll("button")[1]?.click();
    expect(opened).toEqual(["B"]);
  });

  it("says when there is nothing around", () => {
    expect(nearbyList([], () => {}, { ja: true }).textContent).toContain("300 m 以内に場所はありません");
  });
});

describe("isClickAction", () => {
  it("knows the actions an attribute can name", () => {
    expect(["profile", "nearby", "route"].filter(isClickAction)).toEqual(["profile", "nearby"]);
  });
});
