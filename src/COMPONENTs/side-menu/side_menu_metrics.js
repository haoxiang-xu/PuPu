import { CONTROL_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";

/* One set of sizes for every pane of the side menu (#484): the chat list,
   the Agent Builder's list and Teams draw their rows, titles and nav
   buttons at the same scale. Radii come from the shared tiers: a row is a
   control (CONTROL_RADIUS). */

export const SIDE_MENU_ROW_HEIGHT = 34;
export const SIDE_MENU_FONT_SIZE = 14;
export const SIDE_MENU_NAV_FONT_SIZE = 14.5;
export const SIDE_MENU_ICON_SIZE = 17;
export const SIDE_MENU_ROW_RADIUS = CONTROL_RADIUS;

/* A nav button (Models, Tools, Workspaces, the drill entries). */
export const sideMenuNavButtonStyle = {
  width: "100%",
  justifyContent: "flex-start",
  fontSize: SIDE_MENU_NAV_FONT_SIZE,
  padding: "7px 9px",
  gap: 10,
  borderRadius: SIDE_MENU_ROW_RADIUS,
  marginBottom: 1,
  WebkitAppRegion: "no-drag",
  iconSize: SIDE_MENU_ICON_SIZE,
};

/* A section's caption (Chats, Rooms, Agents): sentence case in the theme's
   secondary label colour, the way a macOS sidebar names its groups. It used
   to be uppercase, letter-spaced and at a third of the text's opacity,
   which read as faint rather than quiet. */
export const sideMenuSectionTitleStyle = (theme) => ({
  fontSize: 12.5,
  fontWeight: 600,
  fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
  color: "var(--pupu-text-muted)",
  userSelect: "none",
  WebkitUserSelect: "none",
});
