import { lazy, Suspense, useContext, useRef } from "react";
import { ConfigContext, NavigationContext } from "../../CONTAINERs/config/context";
import ArcSpinner from "../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import { SIDE_MENU_WIDTH, sideMenuWidthCss } from "../../SERVICEs/side_menu_width";

const PluginsShell = lazy(() =>
  import("./plugins_shell").then((m) => ({ default: m.PluginsShell })),
);

function StoreLoading() {
  const { onThemeMode } = useContext(ConfigContext) || {};
  return (
    <div style={{ height: "100%", display: "flex", alignItems: "center", justifyContent: "center" }}>
      <ArcSpinner size={24} stroke_width={2} color={onThemeMode === "dark_mode" ? "#aaa" : "#555"} />
    </div>
  );
}

/* The Plugins store's page (#207, #484): a mode of its own like Teams and
   the Agent Builder, in the main area right of the side menu instead of a
   modal. Mounted on the first visit and kept, hidden, after it, so an
   install or a sign-in in flight survives a trip back to the chat. */
export default function StoreWorkspaceHost() {
  const { appMode, setAppMode } = useContext(NavigationContext) || {};
  const {
    onFragment,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    sideMenuResizing = false,
  } = useContext(ConfigContext) || {};
  const active = appMode === "store";
  const visitedRef = useRef(false);
  if (active) visitedRef.current = true;
  if (!visitedRef.current) return null;
  return (
    <div
      data-testid="store-workspace"
      aria-hidden={active ? undefined : true}
      inert={active ? undefined : true}
      style={{
        position: "absolute",
        top: 0,
        bottom: 0,
        right: 0,
        left: onFragment === "side_menu" ? sideMenuWidthCss(sideMenuWidth) : 0,
        transition: sideMenuResizing ? "none" : "left 0.3s ease",
        visibility: active ? "visible" : "hidden",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <Suspense fallback={<StoreLoading />}>
        <PluginsShell onCloseModal={() => setAppMode?.("chat")} />
      </Suspense>
    </div>
  );
}
