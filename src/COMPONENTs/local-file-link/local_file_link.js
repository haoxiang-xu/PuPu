import { useCallback } from "react";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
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

export const LocalFileLink = ({ target, className, children, inertColor }) => {
  const { t } = useTranslation();
  const path = typeof target === "string" ? target.trim() : "";
  const shownPath = displayPath(path);
  const openable = isOpenableLocalTarget(path);

  const open = useCallback(async () => {
    try {
      const result = await runtimeBridge.openLocalFile(path);
      if (result.ok) return;
      toast.error(
        result.error === "not_found"
          ? t("local_file_link.not_found", { path: shownPath })
          : t("local_file_link.open_failed"),
        { duration: TOAST_DURATION },
      );
    } catch {
      toast.error(t("local_file_link.open_failed"), { duration: TOAST_DURATION });
    }
  }, [path, shownPath, t]);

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
    // eslint-disable-next-line jsx-a11y/anchor-is-valid
    <a
      data-local-file-link="open"
      role="link"
      tabIndex={0}
      className={className}
      title={shownPath}
      onClick={onClick}
      onKeyDown={onKeyDown}
      style={{ cursor: "pointer" }}
    >
      {children}
    </a>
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
