import { expect, it } from "vitest";

it("loads without a DOM, as on a server that renders a page", async () => {
  expect(typeof HTMLElement).toBe("undefined");
  const { Map, QueriaMapElement } = await import("./index.js");
  expect([typeof Map, typeof QueriaMapElement]).toEqual(["function", "function"]);
});
