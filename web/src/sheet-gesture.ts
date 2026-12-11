// Phone bottom sheets that follow the finger: drag down to close, flick to throw, rubber-band upward.
// Follows Apple's fluid-interface rules: 1:1 tracking, ~10px hysteresis, release velocity handed to a
// critically damped spring, momentum projection to choose close vs. settle, and grab-mid-flight interrupts.

const HYSTERESIS_PX = 10;
const DECELERATION = 0.995; // between Apple's 0.99 (snappy) and 0.998 (scroll): a short fast flick is enough to close
const NO_DRAG = "input, textarea, select, button, a, label, [contenteditable], .no-sheet-drag";

/** Apple's projection: where a flick would come to rest under exponential deceleration. */
export function projectDistance(velocityPxPerSec: number, rate = DECELERATION): number {
  return ((velocityPxPerSec / 1000) * rate) / (1 - rate);
}

/** Progressive resistance past a boundary instead of a hard stop. */
export function rubberband(overshoot: number, dimension: number, constant = 0.55): number {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/** Short tap of haptic feedback on phones that support it; silent elsewhere. */
export function haptic(ms = 8): void {
  if (typeof navigator !== "undefined" && typeof navigator.vibrate === "function") navigator.vibrate(ms);
}

interface Spring {
  readonly stop: () => void;
}

/** Damping ratio + response (Apple's parameters) integrated per frame, starting from the live value and velocity. */
function springTo(from: number, to: number, velocity: number, damping: number, response: number, onFrame: (v: number) => void, onDone: () => void): Spring {
  const k = (2 * Math.PI / response) ** 2;
  const c = (4 * Math.PI * damping) / response;
  let x = from;
  let v = velocity;
  let last = performance.now();
  let raf = 0;
  const step = (now: number): void => {
    const dt = Math.min(0.032, (now - last) / 1000);
    last = now;
    v += (-k * (x - to) - c * v) * dt;
    x += v * dt;
    if (Math.abs(x - to) < 0.5 && Math.abs(v) < 20) {
      onFrame(to);
      onDone();
      return;
    }
    onFrame(x);
    raf = requestAnimationFrame(step);
  };
  raf = requestAnimationFrame(step);
  return { stop: () => cancelAnimationFrame(raf) };
}

function isPhoneLayout(): boolean {
  return typeof window === "undefined" || typeof window.matchMedia !== "function" || !window.matchMedia("(min-width: 760px)").matches;
}

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface DragState {
  id: number;
  startY: number;
  startX: number;
  base: number;
  engaged: boolean;
  history: { y: number; t: number }[];
}

function releaseVelocity(history: readonly { y: number; t: number }[]): number {
  const last = history[history.length - 1];
  if (!last || history.length < 2) return 0;
  const first = history.find((h) => last.t - h.t <= 100) ?? history[0];
  if (!first) return 0;
  const dt = (last.t - first.t) / 1000;
  return dt > 0 ? (last.y - first.y) / dt : 0;
}

/** After release: project the flick, then spring home or off screen carrying the finger's velocity. */
function settle(offset: number, v: number, height: number, paint: (y: number) => void, onRest: () => void, dismiss: () => void): Spring | null {
  // Decide on where the gesture is going: a slow long pull and a short fast flick both close; a flick back up keeps it open.
  const close = offset + projectDistance(v) > height * 0.45;
  if (close) haptic();
  if (prefersReducedMotion()) {
    if (close) dismiss();
    else paint(0);
    return null;
  }
  // Settling home is near-critically damped; closing is critically damped so the sheet never bounces back into view.
  return springTo(offset, close ? height + 24 : 0, v, close ? 1 : 0.9, close ? 0.32 : 0.36, paint, () => {
    onRest();
    if (close) dismiss();
  });
}

function currentScrollTop(sheet: HTMLElement): number {
  const body = sheet.querySelector(".composer-body");
  return Math.max(sheet.scrollTop, body ? body.scrollTop : 0);
}

function hasFocusedInput(sheet: HTMLElement): boolean {
  const active = typeof document === "undefined" ? null : document.activeElement;
  return active !== null && sheet.contains(active) && Boolean(active.closest("input, textarea, select"));
}

// A downward pull at the top of the sheet is ours, not a scroll: stop the browser claiming it
// (it would otherwise send pointercancel and the sheet would stop following the finger).
function guardTouchScroll(sheet: HTMLElement, isEngaged: () => boolean): void {
  let touchY = 0;
  sheet.addEventListener("touchstart", (ev) => {
    touchY = ev.touches[0]?.clientY ?? 0;
  }, { passive: true });
  sheet.addEventListener("touchmove", (ev) => {
    if (!isPhoneLayout() || ev.touches.length !== 1) return;
    const engaged = isEngaged();
    const target = ev.target as Element | null;
    if (target?.closest(NO_DRAG) && !engaged) return;
    const pullingDown = (ev.touches[0]?.clientY ?? 0) > touchY;
    if (engaged || (currentScrollTop(sheet) <= 0 && pullingDown)) ev.preventDefault();
  }, { passive: false });
}

/**
 * Make a bottom sheet draggable. `onDismiss` runs after the sheet has been thrown off screen,
 * and must close it the normal way (remove the open class), which also resets the inline styles here.
 */
export function attachSheetDrag(sheet: HTMLElement, backdrop: HTMLElement, onDismiss: () => void): void {
  let offset = 0;
  let spring: Spring | null = null;
  let drag: DragState | null = null;

  const paint = (y: number): void => {
    offset = y;
    sheet.style.transform = y === 0 ? "" : `translate3d(0, ${y}px, 0)`;
    const h = sheet.offsetHeight || 1;
    backdrop.style.opacity = y <= 0 ? "" : String(Math.max(0, 1 - y / h));
  };
  const reset = (): void => {
    spring?.stop();
    spring = null;
    drag = null;
    sheet.classList.remove("is-dragging");
    paint(0);
  };

  sheet.addEventListener("pointerdown", (ev) => {
    if (!isPhoneLayout() || ev.button > 0) return;
    const target = ev.target as Element | null;
    const onHandle = Boolean(target?.closest(".sheet-handle, .sheet-grab"));
    if (!onHandle && (currentScrollTop(sheet) > 0 || target?.closest(NO_DRAG) || hasFocusedInput(sheet))) return;
    spring?.stop(); // grab mid-flight: continue from the live position
    spring = null;
    drag = { id: ev.pointerId, startY: ev.clientY, startX: ev.clientX, base: offset, engaged: onHandle || offset !== 0, history: [{ y: ev.clientY, t: ev.timeStamp }] };
    if (drag.engaged) {
      if (onHandle) ev.preventDefault(); // no text selection when a mouse grabs the handle
      sheet.setPointerCapture?.(ev.pointerId);
      sheet.classList.add("is-dragging");
    }
  });

  sheet.addEventListener("pointermove", (ev) => {
    if (!drag || ev.pointerId !== drag.id) return;
    const dy = ev.clientY - drag.startY;
    if (!drag.engaged) {
      const dx = ev.clientX - drag.startX;
      if (Math.abs(dy) < HYSTERESIS_PX && Math.abs(dx) < HYSTERESIS_PX) return;
      if (dy <= 0 || Math.abs(dx) > dy || currentScrollTop(sheet) > 0) {
        drag = null; // a scroll or sideways swipe: let the browser have it
        return;
      }
      drag.engaged = true;
      drag.startY = ev.clientY; // start tracking from here so the sheet doesn't jump by the threshold
      sheet.setPointerCapture?.(ev.pointerId);
      sheet.classList.add("is-dragging");
    }
    ev.preventDefault();
    const raw = drag.base + (ev.clientY - drag.startY);
    paint(raw >= 0 ? raw : rubberband(raw, sheet.offsetHeight || 600));
    drag.history.push({ y: ev.clientY, t: ev.timeStamp });
    if (drag.history.length > 8) drag.history.shift();
  });

  const finish = (ev: PointerEvent): void => {
    if (!drag || ev.pointerId !== drag.id) return;
    const wasEngaged = drag.engaged;
    const v = releaseVelocity(drag.history);
    drag = null;
    sheet.classList.remove("is-dragging");
    if (!wasEngaged) return;
    spring = settle(offset, v, sheet.offsetHeight || 600, paint, () => {
      spring = null;
    }, () => {
      onDismiss();
      reset();
    });
  };
  sheet.addEventListener("pointerup", finish);
  sheet.addEventListener("pointercancel", finish);

  guardTouchScroll(sheet, () => drag?.engaged === true);
}

function keepFocusedControlVisible(target: EventTarget | null): void {
  const el = target instanceof Element ? target : null;
  if (el !== null && el.matches("input, textarea, select")) {
    (el as HTMLElement).scrollIntoView?.({ block: "center", behavior: "smooth" });
  }
}

export function attachComposerViewport(
  shell: HTMLElement,
  sheet: HTMLElement,
  formRef: HTMLFormElement,
): { readonly sync: () => void; readonly reset: () => void } {
  const reset = (): void => {
    sheet.style.height = "";
    sheet.style.maxHeight = "";
    sheet.style.bottom = "";
  };
  const sync = (): void => {
    if (typeof window === "undefined" || !shell.classList.contains("is-open")) return;
    if (window.innerWidth >= 760) {
      reset();
      return;
    }
    const vv = window.visualViewport;
    if (vv !== null && vv !== undefined) {
      sheet.style.height = `${Math.round(vv.height * 0.96)}px`;
      sheet.style.maxHeight = `${Math.round(vv.height)}px`;
      sheet.style.bottom = `${Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))}px`;
    }
    const active = typeof document === "undefined" ? null : document.activeElement;
    if (active !== null && formRef.contains(active)) keepFocusedControlVisible(active);
  };
  if (typeof window !== "undefined") {
    window.visualViewport?.addEventListener("resize", sync);
    window.visualViewport?.addEventListener("scroll", sync);
  }
  formRef.addEventListener("focusin", (ev) => {
    keepFocusedControlVisible(ev.target);
    if (typeof window !== "undefined") {
      window.setTimeout(() => keepFocusedControlVisible(ev.target), 180);
    }
  });
  return { sync, reset };
}
