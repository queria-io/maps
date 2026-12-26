// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import type { Map } from "./map.js";
import { SearchBox } from "./search.js";

afterEach(() => { vi.unstubAllGlobals(); });

it("keeps the list closed once a place is chosen, while another search is still waiting", async () => {
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const q = new URL(input instanceof Request ? input.url : input).searchParams.get("q");
    return Response.json({ results: [{ name: q, latitude: 35.681, longitude: 139.767 }] });
  });
  const maplibre = { getCenter: () => ({ lng: 139.767, lat: 35.681 }), flyTo: () => undefined };
  const box = new SearchBox({ maplibre } as unknown as Map, { marker: false }).onAdd();
  const [input, list] = [box.querySelector("input"), box.querySelector("ul")];
  if (!input || !list) throw new Error("no box");
  const type = (q: string) => {
    input.value = q;
    input.dispatchEvent(new Event("input"));
  };
  type("東京");
  await vi.waitFor(() => expect(list.textContent).toBe("東京"));
  type("東京駅");
  list.querySelector("li")?.click();
  await new Promise((done) => setTimeout(done, 300));
  expect(input.value).toBe("東京");
  expect(list.style.display).toBe("none");
});
