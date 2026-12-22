import { useContext } from "react";

import { ConfigContext } from "../../CONTAINERs/config/context";
import { Z } from "../layer/z_layers";
import { windowStateBridge } from "../../SERVICEs/bridges/window_state_bridge";
import usePresentationPlatform from "../mini_react/use_presentation_platform";
import WindowControls, { windowControlsInset } from "./window_controls";

const TOP_BAR_HEIGHT = 50;

/* How much of the bar's fade shows, 1 (the default) to 0. A full-bleed
   picture under it sets 0 on the root while it is up, and removes it. */
const TITLE_BAR_COVER = "--pupu-title-bar-cover";

const hasElectronWindowControls = () => {
  if (typeof window === "undefined") {
    return false;
  }
  return Boolean(
    window.runtime?.isElectron === true &&
    windowStateBridge.isActionAvailable(),
  );
};
const TitleBar = () => {
  const { theme, appMode } = useContext(ConfigContext);

  const isElectron = hasElectronWindowControls();
  /* the PRESENTED platform (#256): a dev override can make a darwin host
     draw the Windows cluster, or a win32 host leave room for traffic lights */
  const platform = usePresentationPlatform();
  const isDarwin = platform === "darwin";
  const isLinux = platform === "linux";

  if (!isElectron) {
    return null;
  }

  /* Read the live CSS variables, not the JS theme. The title bar's fade sits
     directly over the message list, so a stale value reads as the top of the
     list refusing to follow the rest of the shell: `theme` only moves when
     the theme editor commits, while --pupu-* move on every preview frame.
     The JS value stays as the var's fallback — same value, just demoted to
     the role it can actually fill. */
  const themeBackground = theme?.backgroundColor || "rgba(22, 22, 24, 0.86)";
  const themeForeground = theme?.color || "rgba(255, 255, 255, 0.92)";
  const topBarBackground = `var(--pupu-background, ${themeBackground})`;
  const topBarForeground = `var(--pupu-text, ${themeForeground})`;

  // Create gradient background (solid at top, transparent at bottom)
  const cover = `var(${TITLE_BAR_COVER}, 1)`;
  const gradientBackground = `linear-gradient(180deg, ${topBarBackground} 32%, transparent 100%) 0 0 / 100% calc(${cover} * 100%) no-repeat`;


  return (
    <div
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height: TOP_BAR_HEIGHT,
        zIndex: Z.APP_CHROME,
        background: appMode === "agents" ? "transparent" : gradientBackground,

        WebkitBackdropFilter: appMode === "agents" ? "none" : `blur(calc(${cover} * 20px))`,
        color: topBarForeground,
        WebkitAppRegion: "drag",
        userSelect: "none",
        WebkitUserSelect: "none",
      }}
    >
      {!isDarwin ? (
        <WindowControls
          style={{
            position: "absolute",
            top: "50%",
            right: windowControlsInset(isLinux),
            transform: "translateY(-50%)",
          }}
        />
      ) : null}
    </div>
  );
};

export { TOP_BAR_HEIGHT, TITLE_BAR_COVER };
export default TitleBar;
