import { useCallback, useContext, useMemo, useState } from "react";
import ContextMenu from "../../BUILTIN_COMPONENTs/context_menu/context_menu";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { runtimeBridge } from "../../SERVICEs/bridges/unchain_bridge";
import { toast } from "../../SERVICEs/toast";

/* A link in a chat answer or a Teams message that points at a file on this
   computer (#484). Clicking it asks the main process to open the file in
   the system's default app: HTML in the default browser, PDF in Preview.
   The main process decides what is safe to open; a type that is not on its
   allowlist (scripts, apps, executables) is only revealed in Finder or
   Explorer. The link is never an href, so it cannot navigate the app window.

   Only absolute targets can be opened: /Users/..., C:\..., ~/..., file://.
   A relative path has no single folder to resolve against (a chat can have
   several workspaces), so it stays text with its target as the tooltip. */
const OPENABLE_TARGET = /^(?:file:|\/(?!\/)|~(?:$|[\\/])|[a-z]:[\\/])/i;

export const isOpenableLocalTarget = (target) =>
  typeof target === "string" && OPENABLE_TARGET.test(target.trim());

const displayPath = (target) => {
  try {
    return decodeURIComponent(target);
  } catch {
    return target;
  }
};

const TOAST_DURATION = 5000;

/* Finder on macOS, Explorer on Windows, the file manager elsewhere. */
const revealLabelKey = () => {
  const agent =
    typeof navigator !== "undefined" ? navigator.userAgent || "" : "";
  if (/Macintosh|Mac OS X/.test(agent))
    return "local_file_link.menu.reveal_finder";
  if (/Windows/.test(agent)) return "local_file_link.menu.reveal_explorer";
  return "local_file_link.menu.reveal_folder";
};

const CLOSED_MENU = Object.freeze({ visible: false, x: 0, y: 0 });
const stopEvent = (event) => event.stopPropagation();

export const LocalFileLink = ({ target, className, children, inertColor }) => {
  const { t } = useTranslation();
  const path = typeof target === "string" ? target.trim() : "";
  const shownPath = displayPath(path);
  const openable = isOpenableLocalTarget(path);

  const { onThemeMode } = useContext(ConfigContext) || {};
  const [menu, setMenu] = useState(CLOSED_MENU);

  const run = useCallback(
    async (action) => {
      try {
        const result = await action(path);
        if (result.ok) return;
        toast.error(
          result.error === "not_found"
            ? t("local_file_link.not_found", { path: shownPath })
            : t("local_file_link.open_failed"),
          { duration: TOAST_DURATION },
        );
      } catch {
        toast.error(t("local_file_link.open_failed"), {
          duration: TOAST_DURATION,
        });
      }
    },
    [path, shownPath, t],
  );
  const open = useCallback(() => run(runtimeBridge.openLocalFile), [run]);
  const reveal = useCallback(
    () => run(runtimeBridge.showLocalFileInFolder),
    [run],
  );
  const copyPath = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(shownPath);
    } catch {
      toast.error(t("local_file_link.copy_failed"), {
        duration: TOAST_DURATION,
      });
    }
  }, [shownPath, t]);

  /* Right-click: open, show in Finder / Explorer without opening, or copy
     the path. The message's own menu, if any, does not open as well. */
  const onContextMenu = useCallback((event) => {
    event.preventDefault();
    event.stopPropagation();
    let { clientX: x, clientY: y } = event;
    if (!x && !y) {
      // From the keyboard (menu key, Shift+F10): place it under the link.
      const rect = event.currentTarget.getBoundingClientRect();
      x = rect.left;
      y = rect.bottom;
    }
    setMenu({ visible: true, x, y });
  }, []);
  const closeMenu = useCallback(() => setMenu(CLOSED_MENU), []);
  const menuItems = useMemo(
    () => [
      {
        icon: "external_link",
        label: t("local_file_link.menu.open"),
        onClick: () => {
          closeMenu();
          open();
        },
      },
      {
        icon: "folder_open",
        label: t(revealLabelKey()),
        onClick: () => {
          closeMenu();
          reveal();
        },
      },
      { type: "separator" },
      {
        icon: "copy",
        label: t("local_file_link.menu.copy_path"),
        onClick: () => {
          closeMenu();
          copyPath();
        },
      },
    ],
    [t, open, reveal, copyPath, closeMenu],
  );

  const onClick = useCallback(
    (event) => {
      event.preventDefault();
      open();
    },
    [open],
  );
  const onKeyDown = useCallback(
    (event) => {
      if (event.key !== "Enter") return;
      event.preventDefault();
      open();
    },
    [open],
  );

  if (!openable) {
    return (
      <span
        data-local-file-link="inert"
        className={className}
        title={shownPath}
        style={inertColor ? { color: inertColor } : undefined}
      >
        {children}
      </span>
    );
  }
  /* An <a> so the Markdown link style applies, and on purpose without an
     href: an href would let the window navigate to the file. It is still
     reachable by keyboard (tabIndex 0, Enter opens), which is what the lint
     rule below guards. */
  return (
    <>
      {/* eslint-disable-next-line jsx-a11y/anchor-is-valid */}
      <a
        data-local-file-link="open"
        role="link"
        tabIndex={0}
        className={className}
        title={shownPath}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onContextMenu={onContextMenu}
        style={{ cursor: "pointer" }}
      >
        {children}
      </a>
      {/* Beside the link, not in it: events in the portalled menu bubble up
        the React tree, and a click on a row must neither open the file
        through the link nor reach the message around it. */}
      {menu.visible && (
        <span
          onClick={stopEvent}
          onMouseDown={stopEvent}
          onContextMenu={stopEvent}
        >
          <ContextMenu
            visible
            x={menu.x}
            y={menu.y}
            items={menuItems}
            onClose={closeMenu}
            isDark={onThemeMode === "dark_mode"}
          />
        </span>
      )}
    </>
  );
};

/* The `a` component for Markdown: local targets become a LocalFileLink, any
   other link renders as before. */
export const MarkdownLocalAwareLink = ({ children, ...props }) => {
  const localTarget = props["data-local-href"];
  if (localTarget) {
    return (
      <LocalFileLink target={localTarget} className={props.className}>
        {children}
      </LocalFileLink>
    );
  }
  return <a {...props}>{children}</a>;
};
