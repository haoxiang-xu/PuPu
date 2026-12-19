import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import ArcSpinner from "../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import { CONTROL_RADIUS } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { LocalFileLink } from "../local-file-link/local_file_link";
import { PILL, useRoomPalette } from "./room_atoms";
import { RoomHint } from "./room_hints";

/* Files in a room message (#588). Main keeps each file under the room's
   own folder and every read of a message gives its path on this computer,
   so a file opens as a local file link does (#484): the system's default
   app for a document or picture, only Finder / Explorer for anything that
   could run. Agents read the same path. */

/* Limits Main enforces (validate.js LIMITS); checked here first so a file
   that cannot go is refused before its bytes cross IPC. */
export const MAX_FILE_BYTES = 25 * 1024 * 1024;
export const MAX_FILES = 10;

export const formatBytes = (bytes) => {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
};

/* The extension in capitals, as a hint of the kind of file under its name. */
const kindOf = (name = "") => {
  const dot = name.lastIndexOf(".");
  return dot > 0 && name.length - dot <= 6 ? name.slice(dot + 1).toUpperCase() : "";
};

const FileCard = ({ file }) => {
  const c = useRoomPalette();
  const kind = kindOf(file.name);
  const card = (
    <span
      data-testid="room-file"
      style={{
        display: "inline-flex",
        alignItems: "center",
        gap: 10,
        maxWidth: 280,
        padding: "7px 12px 7px 9px",
        borderRadius: CONTROL_RADIUS,
        border: `1px solid ${c.border}`,
        background: c.card,
        color: c.text,
        fontFamily: c.font,
        boxSizing: "border-box",
        textDecoration: "none",
      }}
    >
      <span
        style={{
          width: 30,
          height: 30,
          flexShrink: 0,
          borderRadius: CONTROL_RADIUS,
          background: c.bubble,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon src="file_text" color={c.muted} style={{ width: 16, height: 16 }} />
      </span>
      <span style={{ minWidth: 0, display: "flex", flexDirection: "column", gap: 1 }}>
        <span
          style={{
            fontSize: 13,
            lineHeight: "17px",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {file.name}
        </span>
        <span style={{ fontSize: 11, lineHeight: "14px", color: c.muted }}>
          {kind ? `${kind} · ${formatBytes(file.size)}` : formatBytes(file.size)}
        </span>
      </span>
    </span>
  );
  // A pending row has no path yet: it shows the file, it does not open it.
  return file.path ? <LocalFileLink target={file.path}>{card}</LocalFileLink> : card;
};

/* Under a message: one card per file, wrapping. `align` "end" for the
   owner's own messages, which sit on the right. */
export const RoomFiles = ({ files, align = "start", style }) => {
  if (!Array.isArray(files) || files.length === 0) return null;
  return (
    <div
      data-testid="room-files"
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 6,
        justifyContent: align === "end" ? "flex-end" : "flex-start",
        ...style,
      }}
    >
      {files.map((file) => (
        <FileCard key={file.file_id || file.name} file={file} />
      ))}
    </div>
  );
};

/* The files waiting to go with the next message, over the composer: a chip
   each, with a spinner while it uploads and × to take it back. */
export const ComposerFiles = ({ files, onRemove }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  if (!files.length) return null;
  return (
    <div data-testid="room-composer-files" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
      {files.map((file) => (
        <span
          key={file.localId}
          data-testid="room-composer-file"
          data-state={file.state}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            maxWidth: 240,
            padding: "4px 4px 4px 10px",
            borderRadius: PILL,
            border: `1px solid ${c.border}`,
            background: c.card,
            fontFamily: c.font,
            fontSize: 12,
            lineHeight: "18px",
            color: c.text,
          }}
        >
          {file.state === "uploading" ? (
            <span aria-label={t("rooms.files.uploading")} style={{ display: "flex", flexShrink: 0 }}>
              <ArcSpinner size={11} stroke_width={2} color={c.muted} />
            </span>
          ) : (
            <Icon src="file_text" color={c.muted} style={{ width: 13, height: 13, flexShrink: 0 }} />
          )}
          <span style={{ minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
            {file.name}
          </span>
          <span style={{ color: c.muted, flexShrink: 0 }}>{formatBytes(file.size)}</span>
          <RoomHint label={t("rooms.files.remove", { name: file.name })}>
            <button
              type="button"
              data-testid="room-composer-file-remove"
              aria-label={t("rooms.files.remove", { name: file.name })}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onRemove(file.localId)}
              style={{
                width: 20,
                height: 20,
                flexShrink: 0,
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                border: "none",
                borderRadius: PILL,
                background: "transparent",
                cursor: "pointer",
                padding: 0,
              }}
            >
              <Icon src="close" style={{ width: 12, height: 12 }} color={c.muted} />
            </button>
          </RoomHint>
        </span>
      ))}
    </div>
  );
};
