// @vitest-environment happy-dom
// Phone sheet gesture: momentum projection, rubber-banding, and 1:1 drag tracking from the handle.
import { beforeEach, describe, expect, it } from "vitest";
import { attachSheetDrag, projectDistance, rubberband } from "../src/sheet-gesture";

function pointer(type: string, y: number): PointerEvent {
  return new PointerEvent(type, { pointerId: 1, clientX: 100, clientY: y, bubbles: true, button: 0 });
}

describe("sheet gesture", () => {
  beforeEach(() => {
    // Phone width: the drag only runs below the 760px desktop breakpoint.
    const phone = (query: string): MediaQueryList => ({ matches: false, media: query, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }) as MediaQueryList;
    Object.defineProperty(window, "matchMedia", { configurable: true, value: phone });
  });

  it("projects a flick with exponential deceleration and resists past the edge", () => {
    expect(projectDistance(1000, 0.99)).toBeCloseTo(99, 5);
    expect(projectDistance(0)).toBe(0);
    const pulled = rubberband(100, 600);
    expect(pulled).toBeGreaterThan(0);
    expect(pulled).toBeLessThan(100);
    expect(rubberband(-100, 600)).toBeCloseTo(-pulled, 5);
  });

  it("follows the finger 1:1 from the handle and fades the backdrop", () => {
    document.body.innerHTML = "";
    const backdrop = document.createElement("div");
    const sheet = document.createElement("div");
    const handle = document.createElement("div");
    handle.className = "sheet-handle";
    sheet.append(handle);
    document.body.append(backdrop, sheet);
    Object.defineProperty(sheet, "offsetHeight", { value: 600 });
    attachSheetDrag(sheet, backdrop, () => {});
    handle.dispatchEvent(pointer("pointerdown", 100));
    handle.dispatchEvent(pointer("pointermove", 220));
    expect(sheet.style.transform).toContain("120px");
    expect(sheet.classList.contains("is-dragging")).toBe(true);
    expect(Number(backdrop.style.opacity)).toBeCloseTo(0.8, 5);
  });

  it("leaves taps on form fields alone", () => {
    document.body.innerHTML = "";
    const backdrop = document.createElement("div");
    const sheet = document.createElement("div");
    const input = document.createElement("input");
    sheet.append(input);
    document.body.append(backdrop, sheet);
    attachSheetDrag(sheet, backdrop, () => {});
    input.dispatchEvent(pointer("pointerdown", 100));
    input.dispatchEvent(pointer("pointermove", 260));
    expect(sheet.style.transform).toBe("");
  });
});
