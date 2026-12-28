/* The look of the user's own message: a white card on the window ground
   in light mode, the raised surface in dark mode (#484). The main chat and
   a room's own messages share it, so the two never drift apart. */
export const USER_BUBBLE_LIGHT_SHADOW =
  "0 1px 2px rgba(0,0,0,0.05), 0 4px 14px rgba(0,0,0,0.04)";

export const userBubbleSurface = (isDark) => ({
  backgroundColor: "var(--pupu-surface)",
  boxShadow: isDark ? "none" : USER_BUBBLE_LIGHT_SHADOW,
});
