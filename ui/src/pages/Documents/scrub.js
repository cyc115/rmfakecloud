// Touch paging for the viewer: swipe detection and the page scrubber's
// arithmetic, kept pure so they can be tested without a browser.

// a swipe changes the page only when it is clearly horizontal and long enough
export const SWIPE_MIN_PX = 60;

// swipeStep -1 (previous), +1 (next) or 0 for a finished one-finger gesture
// that moved dx, dy pixels; a pinch (more than one finger) never pages
export function swipeStep(dx, dy, fingers = 1) {
  if (fingers !== 1) return 0;
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < 1.5 * Math.abs(dy)) return 0;
  return dx < 0 ? 1 : -1;
}

// a drag shorter than this is a tap: the scrubber ignores taps
export const TAP_SLOP_PX = 8;
// the finger this far above or below the bar scrubs finely
export const FINE_AWAY_PX = 48;
// fine scrubbing: one page per this many pixels, whatever the doc's length
export const FINE_PX_PER_PAGE = 24;

// scrubMove the scrubber's (fractional) page after the finger moved dx pixels
// along a track trackPx wide, while dyAway pixels away from the bar. Moves are
// relative, so touching the bar never jumps; far from the bar a page costs
// FINE_PX_PER_PAGE pixels, so a long document can still be stepped page by page.
export function scrubMove(cur, dx, dyAway, pages, trackPx) {
  if (pages <= 1) return 1;
  let perPx = (pages - 1) / Math.max(trackPx, 1);
  if (Math.abs(dyAway) >= FINE_AWAY_PX) perPx = Math.min(perPx, 1 / FINE_PX_PER_PAGE);
  return Math.min(Math.max(cur + dx * perPx, 1), pages);
}

// fraction of the track (0..1) where page n sits
export function pageFraction(n, pages) {
  return pages <= 1 ? 0 : (n - 1) / (pages - 1);
}
