import puppeteer, { type BrowserWorker } from "@cloudflare/puppeteer";
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderPng, type StaticOptions } from "../src/static";

const OPTIONS: StaticOptions = {
  center: [139.767, 35.681],
  zoom: 14,
  width: 300,
  height: 200,
  scale: 1,
  style: "light",
  layers: [],
  poi: [],
  markers: [],
};

/** A browser whose page finishes drawing, or throws `error` while it loads and never finishes */
const launchWith = (error?: Error) => {
  const listeners = new Map<string, (e: Error) => void>();
  const close = vi.fn(async () => {});
  const page = {
    setViewport: async () => {},
    once: (name: string, listener: (e: Error) => void) => listeners.set(name, listener),
    setContent: async () => {
      if (error) listeners.get("pageerror")?.(error);
    },
    waitForFunction: () => (error ? new Promise(() => {}) : Promise.resolve()),
    screenshot: async () => new Uint8Array([1, 2, 3]),
  };
  const launch = vi
    .spyOn(puppeteer, "launch")
    .mockResolvedValue({ newPage: async () => page, close } as never);
  return { launch, close };
};

afterEach(() => vi.restoreAllMocks());

describe("Static map image", () => {
  const browser = {} as BrowserWorker;

  it("is drawn in a lab session, the only kind with WebGL", async () => {
    const { launch, close } = launchWith();
    expect(new Uint8Array(await renderPng(browser, "", OPTIONS))).toEqual(
      new Uint8Array([1, 2, 3]),
    );
    expect(launch).toHaveBeenCalledWith(browser, { lab: true });
    expect(close).toHaveBeenCalledOnce();
  });

  it("fails with the page's exception without waiting for the timeout", async () => {
    const { close } = launchWith(new Error("Failed to initialize WebGL"));
    await expect(renderPng(browser, "", OPTIONS)).rejects.toThrow("Failed to initialize WebGL");
    expect(close).toHaveBeenCalledOnce();
  });
});
