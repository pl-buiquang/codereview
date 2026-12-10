import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { scrollIntoViewSettled } from "./scroll";

describe("scrollIntoViewSettled", () => {
  let frames: FrameRequestCallback[];
  const flush = (n: number) => {
    for (let i = 0; i < n; i++) {
      const batch = frames;
      frames = [];
      batch.forEach((cb) => cb(0));
    }
  };

  beforeEach(() => {
    frames = [];
    vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => frames.push(cb));
    vi.stubGlobal("cancelAnimationFrame", () => {
      frames = [];
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const mount = (tops: number[]) => {
    const el = document.createElement("div");
    document.body.appendChild(el);
    let i = 0;
    el.getBoundingClientRect = () => ({ top: tops[Math.min(i++, tops.length - 1)] }) as DOMRect;
    el.scrollIntoView = vi.fn();
    return el;
  };

  it("re-scrolls while the target keeps moving, then stops once it holds still", () => {
    const el = mount([500, 300, 300, 120, 120, 120, 120]);
    scrollIntoViewSettled(el);
    flush(10);
    expect(el.scrollIntoView).toHaveBeenCalledTimes(3);
    expect(frames).toHaveLength(0);
  });

  it("scrolls once when the layout is already stable", () => {
    const el = mount([200]);
    scrollIntoViewSettled(el, "start");
    flush(10);
    expect(el.scrollIntoView).toHaveBeenCalledTimes(1);
    expect(el.scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  });

  it("gives up after a bounded number of frames", () => {
    const el = mount(Array.from({ length: 200 }, (_, i) => i * 10));
    scrollIntoViewSettled(el);
    flush(100);
    expect(frames).toHaveLength(0);
    expect((el.scrollIntoView as ReturnType<typeof vi.fn>).mock.calls.length).toBeLessThanOrEqual(31);
  });
});
