// WHAT THE FLOOR'S MOTION RESTS ON (0.8.2), each a seam a test can replace: where the floor's waypoints are (the
// layout), the animation frames and the clock -- and the two facts that stop motion whatever a page wants: a person's
// "reduce motion" setting and a page nobody can see. Both are followed as they change, never read once.
import { createContext, useContext, useSyncExternalStore } from "react";
import type { WaypointMap } from "./officeSim";

export interface FloorLayout {
  width: number;
  waypoints: WaypointMap;
}

export interface FloorEngine {
  // The floor's width and every `[data-wp]` anchor's centre, relative to the floor; null while it is not laid out (too
  // narrow to place anybody, or no layout at all).
  measure: (root: HTMLElement) => FloorLayout | null;
  requestFrame: (callback: FrameRequestCallback) => number;
  cancelFrame: (handle: number) => void;
  now: () => number;
}

function measureLayout(root: HTMLElement): FloorLayout | null {
  const base = root.getBoundingClientRect();
  if (base.width < 100) return null;
  const waypoints: WaypointMap = {};
  root.querySelectorAll<HTMLElement>("[data-wp]").forEach((el) => {
    const key = el.dataset.wp;
    if (!key) return;
    const r = el.getBoundingClientRect();
    waypoints[key] = { x: r.left + r.width / 2 - base.left, y: r.top + r.height / 2 - base.top };
  });
  return { width: base.width, waypoints };
}

export const BROWSER_ENGINE: FloorEngine = {
  measure: measureLayout,
  requestFrame: (callback) => window.requestAnimationFrame(callback),
  cancelFrame: (handle) => window.cancelAnimationFrame(handle),
  now: () => performance.now(),
};

export const FloorEngineContext = createContext<FloorEngine>(BROWSER_ENGINE);

export const useFloorEngine = (): FloorEngine => useContext(FloorEngineContext);

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const reducedQuery = (): MediaQueryList | null => (typeof window.matchMedia === "function" ? window.matchMedia(REDUCED_MOTION) : null);

function subscribeReducedMotion(changed: () => void): () => void {
  const query = reducedQuery();
  query?.addEventListener?.("change", changed);
  return () => query?.removeEventListener?.("change", changed);
}

// A person's "reduce motion" setting, as it is now and whenever it changes.
export const useReducedMotion = (): boolean => useSyncExternalStore(subscribeReducedMotion, () => reducedQuery()?.matches === true, () => false);

function subscribeVisibility(changed: () => void): () => void {
  document.addEventListener("visibilitychange", changed);
  return () => document.removeEventListener("visibilitychange", changed);
}

// Whether anybody can see the page: a hidden tab animates nothing.
export const usePageVisible = (): boolean => useSyncExternalStore(subscribeVisibility, () => document.visibilityState !== "hidden", () => true);
