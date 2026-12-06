import { PlacesError } from "@queria-io/client/places";
import { describe, expect, it } from "vitest";
import { searchErrorMessage } from "./search.js";

describe("searchErrorMessage", () => {
  it("says why the API refused", () => {
    expect(searchErrorMessage(new PlacesError(429, "rate_limited", ""))).toContain("上限");
    expect(searchErrorMessage(new PlacesError(403, "origin_not_allowed", ""))).toContain("ドメイン");
  });

  it("tells other failures of the API from the network", () => {
    expect(searchErrorMessage(new PlacesError(500, "internal", ""))).toContain("しばらく待って");
    expect(searchErrorMessage(new TypeError("Failed to fetch"))).toContain("通信");
  });
});
