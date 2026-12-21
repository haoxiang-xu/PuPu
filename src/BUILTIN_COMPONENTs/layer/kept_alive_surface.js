/* A surface that stays mounted while another mode is showing (the chat under
   Teams or the Agent Builder, an open room under chat, the Agent Builder
   under the rest) hides with this style.

   visibility:hidden alone is not enough: any descendant that sets
   visibility:"visible" itself (an absolutely positioned chip, a rail, an
   expanded panel section) is painted anyway, right on top of whatever mode
   is showing. opacity:0 on the surface can't be overridden from below, so
   nothing inside it can show through. Visible surfaces get no opacity, so
   they make no stacking context of their own. */
export function keptAliveSurfaceStyle(hidden) {
  return hidden
    ? { visibility: "hidden", opacity: 0 }
    : { visibility: "visible" };
}
