import ShadowSurface from "../material/shadow_surface";
import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import ReactDOM from "react-dom";
import AnimatedChildren from "../class/animated_children";
import { Z } from "../layer/z_layers";

/* { Contexts } -------------------------------------------------------------------------------------------------------------- */
import { ConfigContext } from "../../CONTAINERs/config/context";
import {
  colorWithAlpha,
  themeHighlightColor,
} from "../../CONTAINERs/config/theme_highlight";
/* { Contexts } -------------------------------------------------------------------------------------------------------------- */

/* { Components } ------------------------------------------------------------------------------------------------------------ */
import Icon from "../icon/icon";
import ArcSpinner from "../spinner/arc_spinner";
import { relativeLuminance } from "../theme/contrast_window";
/* { Components } ------------------------------------------------------------------------------------------------------------ */

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  Constants                                                                                                                    */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

const ROW_HEIGHT = 30;
const INDENT = 16;
const LINE_LEFT = 9;
const DRAG_THRESHOLD = 5;
const AUTO_EXPAND_DELAY = 500;
/* Modal overlays live at 9999 (modal.js). A label preview that originates
   outside a modal must stay below that barrier; a preview that originates
   inside one is portalled into that modal's own stacking context. */
const MODAL_OVERLAY_SELECTOR = "[data-pupu-modal-overlay-host='true']";
/* A page-mounted preview sits just UNDER modals on purpose. resolveLabelPreviewLayer
   already suppresses it whenever any modal is open, so this is defence in depth:
   if that guard ever regresses, a stale ghost still cannot cover a modal — which
   is exactly the class of bug #178 set out to make structurally impossible. It is
   derived from Z.MODAL rather than written as a number so it tracks the scale. */
const PAGE_LABEL_PREVIEW_Z_INDEX = Z.MODAL - 1;
/* A modal-owned preview is portalled INTO that modal, so it only competes inside
   that stacking context; Z.TOOLTIP carries the same "passive hint, below menus"
   meaning it has everywhere else. */
const MODAL_LABEL_PREVIEW_Z_INDEX = Z.TOOLTIP;
const DRAG_BLOCK_SELECTOR = [
  "input",
  "textarea",
  "select",
  "button",
  "[contenteditable='true']",
  "[data-explorer-drag-disabled='true']",
].join(",");

const resolveLabelPreviewLayer = (row) => {
  if (
    !row ||
    !row.isConnected ||
    typeof document === "undefined" ||
    !document.body
  ) {
    return null;
  }

  const owningModal = row.closest?.(MODAL_OVERLAY_SELECTOR) || null;
  const openModals = Array.from(
    document.querySelectorAll(MODAL_OVERLAY_SELECTOR),
  );
  const topModal = openModals[openModals.length - 1] || null;

  /* Same-z-index modal portals stack in DOM order. Only the top modal may
     surface its own preview; page rows and covered modals are blocked. */
  if (owningModal ? owningModal !== topModal : topModal !== null) {
    return null;
  }

  return {
    portalHost: owningModal || document.body,
    zIndex: owningModal
      ? MODAL_LABEL_PREVIEW_Z_INDEX
      : PAGE_LABEL_PREVIEW_Z_INDEX,
  };
};

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  Helpers                                                                                                                      */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

/** Determine node type — explicit `type` wins, otherwise infer from children. */
const getNodeType = (node) => {
  if (node.type === "folder" || node.type === "file") return node.type;
  return node.children != null ? "folder" : "file";
};

/** Collect visible items with metadata for DnD hit-testing. */
const collectVisibleItems = (keys, map, expanded, depth = 0) => {
  const items = [];
  for (const key of keys) {
    const node = map[key];
    if (!node) continue;
    const type = getNodeType(node);
    const isExpanded = !!expanded[key];
    const hasChildren = node.children && node.children.length > 0;
    items.push({ id: key, depth, type, isExpanded, hasChildren });
    if (type === "folder" && isExpanded && hasChildren) {
      items.push(
        ...collectVisibleItems(node.children, map, expanded, depth + 1),
      );
    }
  }
  return items;
};

/** Find which parent's children array contains `childKey`. Returns { parentKey, index } or null. */
const findParentInfo = (map, root, childKey) => {
  const rootIdx = root.indexOf(childKey);
  if (rootIdx !== -1) return { parentKey: null, index: rootIdx };
  for (const key of Object.keys(map)) {
    const node = map[key];
    if (node.children) {
      const idx = node.children.indexOf(childKey);
      if (idx !== -1) return { parentKey: key, index: idx };
    }
  }
  return null;
};

/** Compute depth of a key by walking up through parents. */
const findDepthFlat = (map, root, targetKey) => {
  let depth = 0;
  let cur = targetKey;
  while (!root.includes(cur)) {
    let found = false;
    for (const key of Object.keys(map)) {
      if (map[key].children?.includes(cur)) {
        depth++;
        cur = key;
        found = true;
        break;
      }
    }
    if (!found) break;
  }
  return depth;
};

/** Shallow-copy the store so we can mutate arrays safely. */
const cloneStore = ({ map, root }) => {
  const newMap = {};
  for (const [k, v] of Object.entries(map)) {
    newMap[k] = v.children ? { ...v, children: [...v.children] } : { ...v };
  }
  return { map: newMap, root: [...root] };
};

/** Check if targetId is a descendant of ancestorId. */
const isDescendantOf = (map, ancestorId, targetId) => {
  const node = map[ancestorId];
  if (!node?.children) return false;
  for (const childId of node.children) {
    if (childId === targetId) return true;
    if (isDescendantOf(map, childId, targetId)) return true;
  }
  return false;
};

const shouldSkipRowDragStart = (target) => {
  if (typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  return Boolean(target.closest(DRAG_BLOCK_SELECTOR));
};

/* Row-model composition cache (switch-chain incrementalization Task 3):
   upstream row objects are identity-stable across builds (buildExplorerFromTree
   generation cache), so keep the composed `{ id, ...data }` object identity-
   stable too — it is the `node` prop React.memo compares on ExplorerRow.
   WeakMap keyed on the row object; the entry is pinned to its key so a row
   object reappearing under a different id is re-composed. */
const composedRowNodes = new WeakMap();
const composeRowNode = (key, data) => {
  const cached = composedRowNodes.get(data);
  if (cached && cached.key === key) {
    return cached.node;
  }
  const node = { id: key, ...data };
  composedRowNodes.set(data, { key, node });
  return node;
};

const resolveCharacterAvatarSrc = (avatar) => {
  const rawUrl = typeof avatar?.url === "string" ? avatar.url.trim() : "";
  if (rawUrl) {
    return rawUrl;
  }

  const rawPath =
    typeof avatar?.absolute_path === "string"
      ? avatar.absolute_path.trim()
      : "";
  if (!rawPath) {
    return "";
  }
  if (/^(https?:|data:|file:)/i.test(rawPath)) {
    return rawPath;
  }

  const normalized = rawPath.replace(/\\/g, "/");
  return normalized.startsWith("/")
    ? encodeURI(`file://${normalized}`)
    : encodeURI(`file:///${normalized}`);
};

const getCharacterFallbackInitial = (name) => {
  const normalized =
    typeof name === "string" && name.trim() ? name.trim().charAt(0) : "C";
  return normalized.toUpperCase();
};

const CharacterDragAvatar = ({ avatar, name, isDark, size = 20 }) => {
  const { theme } = useContext(ConfigContext);
  const [imageBroken, setImageBroken] = useState(false);
  const avatarSrc = resolveCharacterAvatarSrc(avatar);
  const showImage = Boolean(avatarSrc) && !imageBroken;

  return (
    <div
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        overflow: "hidden",
        flexShrink: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: isDark
          ? "linear-gradient(160deg, rgba(255,255,255,0.12), rgba(255,255,255,0.04))"
          : "linear-gradient(160deg, rgba(0,0,0,0.1), rgba(0,0,0,0.03))",
        border: isDark
          ? "1px solid rgba(255,255,255,0.10)"
          : "1px solid rgba(0,0,0,0.08)",
        color: isDark ? "rgba(255,255,255,0.86)" : "rgba(0,0,0,0.72)",
        fontSize: 10,
        fontWeight: 700,
        fontFamily: theme?.font?.titleFontFamily || "NunitoSans, sans-serif",
      }}
    >
      {showImage ? (
        <img
          src={avatarSrc}
          alt={`${name || "character"} avatar`}
          onError={() => setImageBroken(true)}
          style={{ width: "100%", height: "100%", objectFit: "cover" }}
        />
      ) : (
        getCharacterFallbackInitial(name)
      )}
    </div>
  );
};

/** Collect the set of visible IDs that form the highlight scope for `hoveredId`.
 *  - File → parent folder + all its visible descendants
 *  - Folder → itself + all its visible descendants */
const collectScopeIds = (hoveredId, map, root, expanded) => {
  if (!hoveredId || !map[hoveredId]) return null;
  const type = getNodeType(map[hoveredId]);

  let scopeRootId;
  if (type === "folder") {
    scopeRootId = hoveredId;
  } else {
    const parent = findParentInfo(map, root, hoveredId);
    if (!parent) return null;
    if (parent.parentKey === null) {
      /* root-level file — just highlight itself */
      return [hoveredId];
    }
    scopeRootId = parent.parentKey;
  }

  /* collect scope root + all visible descendants */
  const ids = [scopeRootId];
  const walk = (parentId) => {
    const n = map[parentId];
    if (n?.children && expanded[parentId]) {
      for (const childId of n.children) {
        if (map[childId]) {
          ids.push(childId);
          walk(childId);
        }
      }
    }
  };
  walk(scopeRootId);
  return ids;
};

/* ── DnD hit-testing helpers ────────────────────────────────────────────────────────────────────────────────────────────────── */

/** Compute AFTER target with Figma-style horizontal nesting control. */
const computeAfterTarget = (
  mouseX,
  itemIndex,
  sourceId,
  visibleItems,
  containerLeft,
) => {
  const item = visibleItems[itemIndex];

  /* find next visible item that is NOT the source */
  let nextItem = null;
  for (let j = itemIndex + 1; j < visibleItems.length; j++) {
    if (visibleItems[j].id !== sourceId) {
      nextItem = visibleItems[j];
      break;
    }
  }

  const maxDepth = item.depth;
  const minDepth = nextItem ? nextItem.depth : 0;

  if (maxDepth <= minDepth) {
    return {
      type: "after",
      targetId: item.id,
      depth: maxDepth,
      index: itemIndex,
    };
  }

  /* horizontal nesting — snap mouse-X to a valid depth */
  const relX = mouseX - containerLeft;
  const depthFromMouse = Math.round((relX - INDENT * 0.5) / INDENT);
  const targetDepth = Math.max(minDepth, Math.min(maxDepth, depthFromMouse));

  return {
    type: "after",
    targetId: item.id,
    depth: targetDepth,
    index: itemIndex,
  };
};

/** Compute the drop target given current mouse position. */
const computeDropTarget = (
  mouseX,
  mouseY,
  sourceId,
  visibleItems,
  rowRefs,
  containerLeft,
) => {
  for (let i = 0; i < visibleItems.length; i++) {
    const item = visibleItems[i];
    if (item.id === sourceId) continue;

    const el = rowRefs.get(item.id);
    if (!el) continue;
    const rect = el.getBoundingClientRect();
    if (mouseY < rect.top || mouseY > rect.bottom) continue;

    const relY = (mouseY - rect.top) / rect.height;

    if (item.type === "folder") {
      if (item.isExpanded && item.hasChildren) {
        /* expanded folder with visible children: top 33 % → before, rest → inside */
        if (relY < 0.33) {
          return {
            type: "before",
            targetId: item.id,
            depth: item.depth,
            index: i,
          };
        }
        return {
          type: "inside",
          targetId: item.id,
          depth: item.depth + 1,
          index: i,
        };
      }
      /* collapsed / empty folder: top 25 % → before, mid 50 % → inside, bottom 25 % → after */
      if (relY < 0.25) {
        return {
          type: "before",
          targetId: item.id,
          depth: item.depth,
          index: i,
        };
      }
      if (relY < 0.75) {
        return {
          type: "inside",
          targetId: item.id,
          depth: item.depth + 1,
          index: i,
        };
      }
      return computeAfterTarget(
        mouseX,
        i,
        sourceId,
        visibleItems,
        containerLeft,
      );
    }

    /* file: top 50 % → before, bottom 50 % → after */
    if (relY < 0.5) {
      return {
        type: "before",
        targetId: item.id,
        depth: item.depth,
        index: i,
      };
    }
    return computeAfterTarget(mouseX, i, sourceId, visibleItems, containerLeft);
  }

  /* mouse below all rows → after last non-source item */
  for (let i = visibleItems.length - 1; i >= 0; i--) {
    if (visibleItems[i].id !== sourceId) {
      return computeAfterTarget(
        mouseX,
        i,
        sourceId,
        visibleItems,
        containerLeft,
      );
    }
  }

  return null;
};

/** Insert `sourceId` at `dropTarget` inside an ALREADY-CLONED { map, root }.
 *
 *  Split out of performDrop so an external drop — a node arriving from
 *  outside this Explorer, see `external_drag` — lands through the exact same
 *  placement rules as an internal move instead of a second implementation of
 *  before/after/inside. performDrop is removal followed by this; an external
 *  drop is this alone, because there is nothing to remove.
 */
const insertAtDropTarget = (map, root, sourceId, dropTarget, expandedRef) => {
  if (dropTarget.type === "inside") {
    const folder = map[dropTarget.targetId];
    if (!folder.children) folder.children = [];
    if (expandedRef.current[dropTarget.targetId]) {
      folder.children.unshift(sourceId);
    } else {
      folder.children.push(sourceId);
    }
    return { map, root };
  }

  if (dropTarget.type === "before") {
    const tgt = findParentInfo(map, root, dropTarget.targetId);
    if (!tgt) return null;
    if (tgt.parentKey === null) {
      root.splice(tgt.index, 0, sourceId);
    } else {
      map[tgt.parentKey].children.splice(tgt.index, 0, sourceId);
    }
    return { map, root };
  }

  if (dropTarget.type === "after") {
    const afterId = dropTarget.targetId;
    const targetDepth = dropTarget.depth;
    const itemDepth = findDepthFlat(map, root, afterId);

    if (targetDepth === itemDepth + 1) {
      /* insert as last child of afterId (expanded folder) */
      const item = map[afterId];
      if (!item.children) item.children = [];
      item.children.push(sourceId);
    } else {
      /* walk up from afterId until we reach an ancestor at targetDepth */
      let curId = afterId;
      let curDepth = itemDepth;
      while (curDepth > targetDepth) {
        const p = findParentInfo(map, root, curId);
        if (!p || p.parentKey === null) break;
        curId = p.parentKey;
        curDepth--;
      }
      const p = findParentInfo(map, root, curId);
      if (!p) return null;
      if (p.parentKey === null) {
        root.splice(p.index + 1, 0, sourceId);
      } else {
        map[p.parentKey].children.splice(p.index + 1, 0, sourceId);
      }
    }
    return { map, root };
  }

  return null;
};

/** Execute the drop and return the new { map, root } or null on failure. */
const performDrop = (store, sourceId, dropTarget, expandedRef) => {
  if (!dropTarget) return null;
  const { map, root } = cloneStore(store);

  /* prevent dropping inside own subtree */
  if (
    dropTarget.targetId === sourceId ||
    isDescendantOf(store.map, sourceId, dropTarget.targetId)
  ) {
    return null;
  }

  /* 1. remove source from its current parent */
  const srcParent = findParentInfo(map, root, sourceId);
  if (!srcParent) return null;
  if (srcParent.parentKey === null) {
    root.splice(srcParent.index, 1);
  } else {
    map[srcParent.parentKey].children.splice(srcParent.index, 1);
  }

  /* 2. insert at target position */
  return insertAtDropTarget(map, root, sourceId, dropTarget, expandedRef);
};

/** Land a node dragged in from OUTSIDE this Explorer.
 *
 *  The source may be handing over a node the tree does not have (a genuine
 *  arrival) or one it is already showing — the skill organizer's unfiled
 *  column lists commands that also sit at the tree's root, so dragging from
 *  it is a MOVE as often as an arrival. Refusing the second case would make
 *  the most ordinary gesture in that panel silently do nothing, so an id
 *  already in the store routes through performDrop and is relocated rather
 *  than duplicated. The flat map keeps exactly one entry per id either way.
 */
const performExternalDrop = (store, nodeId, node, dropTarget, expandedRef) => {
  if (!dropTarget || !nodeId) return null;
  if (store.map[nodeId]) {
    return performDrop(store, nodeId, dropTarget, expandedRef);
  }
  const { map, root } = cloneStore(store);
  map[nodeId] = { ...node };
  return insertAtDropTarget(map, root, nodeId, dropTarget, expandedRef);
};

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  ExplorerRow — one row in the tree                                                                                           */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

/* #597 unread count. A chat row carries `unread_count`; a collapsed folder
   shows `unread_descendant_count`, the total of its chats. 0 = no badge. */
export const readUnreadBadgeCount = (node, isFolder, isExpanded) => {
  const raw = isFolder
    ? isExpanded
      ? 0
      : Number(node?.unread_descendant_count)
    : Number(node?.unread_count);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
};

export const formatUnreadBadgeCount = (count) =>
  count > 99 ? "99+" : String(count);

/* The unread mark takes the timestamp's place at the row's end: a solid
   capsule of the theme's highlight colour with the count in white, or, for
   a chat marked unread by hand (no count), a solid dot of the same colour.
   One signal per slot, so "3 2m" no longer reads as one run of numbers.
   A badge is a pill, not a control, so it takes half its height rather than
   a control radius. The number sits in a cap-trimmed box so flex centring
   centres the digits themselves, not a line box padded by the font's
   descender, which left them riding high. */
const unreadBadgeTextColor = (color) => {
  const hex = String(color || "").trim();
  return /^#([0-9a-f]{6})$/i.test(hex) && relativeLuminance(hex) > 0.55
    ? "rgba(0,0,0,0.86)"
    : "#ffffff";
};

const UnreadCountBadge = ({ count, color, fontSize }) => {
  const height = Math.max(16, Math.round(fontSize * 1.3));
  return (
    <span
      data-explorer-unread-badge=""
      aria-label={`${count} unread`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        justifyContent: "center",
        boxSizing: "border-box",
        minWidth: height,
        height,
        padding: "0 6px",
        borderRadius: height / 2,
        backgroundColor: color,
        color: unreadBadgeTextColor(color),
        fontSize: Math.max(10, fontSize - 2.5),
        fontWeight: 600,
        lineHeight: 1,
        fontVariantNumeric: "tabular-nums",
        flexShrink: 0,
      }}
    >
      <span
        style={{
          display: "block",
          lineHeight: 1,
          textBoxTrim: "trim-both",
          textBoxEdge: "cap alphabetic",
        }}
      >
        {formatUnreadBadgeCount(count)}
      </span>
    </span>
  );
};

const UnreadDot = ({ color }) => (
  <span
    data-explorer-unread-dot=""
    aria-label="unread"
    style={{
      display: "inline-block",
      width: 9,
      height: 9,
      margin: "0 4px",
      borderRadius: "50%",
      backgroundColor: color,
      flexShrink: 0,
    }}
  />
);

const ExplorerRowBase = ({
  node,
  depth,
  isDark,
  colors,
  fontSize,
  isExpanded,
  onToggle,
  draggable,
  isSource,
  registerRowRef,
  onDragStart,
  onHoverRow,
  activeNodeId,
  contextMenuNodeId,
  highlightColor,
  isLockedExpanded,
  rowHeight = ROW_HEIGHT,
  rowRadius = 5,
  rowHover = true,
  /* True when the consumer supplied render_highlight. Its indicator replaces
     ALL of Explorer's built-in selection washes, so the per-row active block
     stands down rather than doubling up behind it. */
  customHighlight = false,
}) => {
  const { theme } = useContext(ConfigContext);
  const isActive =
    !isSource && activeNodeId != null && node.id === activeNodeId;
  const isFolder = getNodeType(node) === "folder";
  const [hovered, setHovered] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [showFull, setShowFull] = useState(false);
  const [ghostRect, setGhostRect] = useState(null);
  const labelRef = useRef(null);
  const hoverTimer = useRef(null);
  const rowRef = useRef(null);

  /* ── combined ref: row element + register for DnD ──── */
  const combinedRef = useCallback(
    (el) => {
      rowRef.current = el;
      if (registerRowRef) registerRowRef(node.id, el);
    },
    [node.id, registerRowRef],
  );

  /* ── visual tokens ───────────────────────────────────
     ONE definition, used by both the default row and the custom-component
     row below. These two used to be duplicated verbatim, which is exactly
     how one of them silently drifts. */
  const selectionBg = `var(--pupu-explorer-selection, ${isDark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.082)"})`;
  const selected = isActive && !customHighlight;
  /* Scope foreground overrides to the row with a selection fill. The label,
     time and icons share that colour, while the overflow preview keeps its own. */
  const rowInk = selected ? "var(--pupu-explorer-selection-text)" : undefined;
  const iconInk = selected ? "currentColor" : undefined;
  const hoverBg = isDark ? "rgba(255,255,255,0.07)" : "rgba(0,0,0,0.055)";
  const activeBg = isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.09)";
  /* When a context menu is open, only the targeted row shows hover bg */
  const isContextMenuTarget = contextMenuNodeId != null && node.id === contextMenuNodeId;
  const suppressHover = contextMenuNodeId != null && !isContextMenuTarget;
  /* rowHover=false drops the HOVER affordance but keeps PRESS: these rows
     are still clickable (folders toggle), and a clickable row with no
     feedback at all is a lost affordance, not a cleaner one. */
  const hoverVisible = rowHover && hovered && !suppressHover;
  const showBg = (hoverVisible || (rowHover && isContextMenuTarget) || pressed) && !isSource;

  const expandIcon = node.expand_icon
    ? node.expand_icon
    : isExpanded
      ? "arrow_down"
      : "arrow_right";

  /* ── overflow tooltip ──────────────────────────────── */
  const checkOverflow = useCallback(() => {
    if (labelRef.current) {
      const el = labelRef.current;
      if (el.scrollWidth > el.clientWidth) {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => {
          hoverTimer.current = null;
          const row = rowRef.current;
          const label = labelRef.current;
          const layer = resolveLabelPreviewLayer(row);
          if (
            !layer ||
            !label ||
            label.scrollWidth <= label.clientWidth
          ) {
            setShowFull(false);
            setGhostRect(null);
            return;
          }
          const rect = row.getBoundingClientRect();
          setGhostRect({
            top: rect.top,
            left: rect.left,
            right: rect.right,
            height: rect.height,
            ...layer,
          });
          setShowFull(true);
        }, 600);
      }
    }
  }, []);

  const clearOverflow = useCallback(() => {
    if (hoverTimer.current) {
      clearTimeout(hoverTimer.current);
      hoverTimer.current = null;
    }
    setShowFull(false);
    setGhostRect(null);
  }, []);

  /* A row can disappear with a delayed preview still queued (folder close,
     filter, modal transition). Never let that timer write into an unmounted
     row or resurrect a stale body portal. */
  useEffect(
    () => () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
    },
    [],
  );

  /* If a modal mounts after a page-level preview is already visible, remove
     the preview rather than merely leaving a hidden portal behind that could
     flash back when the modal exits. The observer exists only for the single
     row currently showing a preview. */
  useEffect(() => {
    if (
      !showFull ||
      typeof document === "undefined" ||
      typeof MutationObserver === "undefined"
    ) {
      return undefined;
    }
    const dismissIfBlocked = () => {
      if (!resolveLabelPreviewLayer(rowRef.current)) clearOverflow();
    };
    dismissIfBlocked();
    const observer = new MutationObserver(dismissIfBlocked);
    /* Modal portals are direct body children. Watching only that boundary
       avoids re-checking on unrelated chat streaming / markdown updates. */
    observer.observe(document.body, { childList: true });
    return () => observer.disconnect();
  }, [showFull, clearOverflow]);

  /* dismiss ghost on any scroll */
  useEffect(() => {
    if (!showFull) return;
    const dismiss = () => {
      if (hoverTimer.current) clearTimeout(hoverTimer.current);
      setShowFull(false);
      setGhostRect(null);
    };
    window.addEventListener("scroll", dismiss, true);
    return () => window.removeEventListener("scroll", dismiss, true);
  }, [showFull]);

  /* ── event handlers ────────────────────────────────── */
  const CLICK_WINDOW_MS = 320;
  const lastClickTimeRef = useRef(0);
  const clickCountRef = useRef(0);

  const handleClick = useCallback(
    (e) => {
      const now = Date.now();
      const elapsed = now - lastClickTimeRef.current;
      lastClickTimeRef.current = now;

      if (elapsed < CLICK_WINDOW_MS) {
        clickCountRef.current += 1;
      } else {
        clickCountRef.current = 1;
      }

      if (clickCountRef.current >= 3) {
        // triple-click → trigger row rename behavior
        clickCountRef.current = 0;
        lastClickTimeRef.current = 0;
        if (node.on_double_click) node.on_double_click(node, e);
        return;
      }

      // single / second click — respond immediately
      if (isFolder) onToggle(node.id);
      if (node.on_click) node.on_click(node, e);
    },
    [isFolder, node, onToggle],
  );

  const handleContextMenu = useCallback(
    (e) => {
      if (node.on_context_menu) node.on_context_menu(node, e);
    },
    [node],
  );

  const handleMouseDown = useCallback(
    (e) => {
      /* 任何按下都立刻收起截断标签的 ghost。按下往往意味着打开 modal 或右键菜单,
         而指针仍停在原行上,mouseleave 永远不会触发 —— 此前 ghost 会一直悬在
         新开的界面前面。放在 shouldSkipRowDragStart 之前:即使这次按下不启动拖拽
         (例如按在 trailing 元素上),交互已经开始,提示就该让位。 */
      clearOverflow();
      if (shouldSkipRowDragStart(e.target)) {
        return;
      }
      setPressed(true);
      if (draggable && e.button === 0 && onDragStart) {
        onDragStart(e, node.id);
      }
    },
    [clearOverflow, draggable, node.id, onDragStart],
  );

  /* ── custom component path ─────────────────────────── */
  if (node.component) {
    return (
      <div
        ref={combinedRef}
        onMouseDown={(e) => {
          if (shouldSkipRowDragStart(e.target)) {
            return;
          }
          setPressed(true);
          if (draggable && e.button === 0 && onDragStart) {
            onDragStart(e, node.id);
          }
        }}
        onMouseEnter={() => {
          setHovered(true);
          if (onHoverRow) onHoverRow(node.id);
        }}
        onMouseLeave={() => {
          setHovered(false);
          setPressed(false);
        }}
        onMouseUp={() => setPressed(false)}
        style={{
          position: "relative",
          opacity: isSource ? 0 : 1,
          height: isSource ? 0 : undefined,
          overflow: isSource ? "hidden" : undefined,
          "--pupu-explorer-row-ink": rowInk,
          transition: "opacity 0.15s ease, height 0.15s ease",
        }}
      >
        {/* ── active (selected) background ──────────────── */}
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            top: 0,
            bottom: 0,
            left: depth * INDENT + 3,
            right: 3,
            borderRadius: 5,
            backgroundColor: selectionBg,
            opacity: selected ? 1 : 0,
            transition: "opacity 0.15s ease",
            pointerEvents: "none",
            zIndex: 0,
          }}
        />

        {/* ── hover / press background ─────────────────── */}
        <span
          aria-hidden="true"
          style={{
            position: "absolute",
            top: pressed ? 1 : 0,
            bottom: pressed ? 1 : 0,
            left: pressed ? depth * INDENT + 4 : depth * INDENT + 3,
            right: pressed ? 4 : 3,
            borderRadius: pressed ? 4 : 5,
            backgroundColor: pressed ? activeBg : hoverBg,
            transform: showBg ? "scale(1)" : "scale(0.97, 0)",
            opacity: showBg ? 1 : 0,
            transition: showBg
              ? "transform 0.2s cubic-bezier(0.2,0.9,0.3,1), opacity 0.15s ease, top 0.1s ease, bottom 0.1s ease, left 0.1s ease, right 0.1s ease, border-radius 0.1s ease"
              : "transform 0.18s cubic-bezier(0.4,0,1,1), opacity 0.12s ease",
            pointerEvents: "none",
            zIndex: 0,
          }}
        />

        <div style={{ position: "relative", zIndex: 1 }}>
          {typeof node.component === "function"
            ? node.component({ node, depth, isExpanded, isActive })
            : node.component}
        </div>
      </div>
    );
  }

  const iconSize = Math.round(fontSize * 1.15);
  const showPrefixSpinner = Boolean(
    node.is_generating ||
    (isFolder && node.has_generating_chat_descendant && !isExpanded),
  );
  /* #597 / #484: an unread row trades its timestamp for the mark: the
     count in a solid capsule of the theme's highlight colour, or a solid
     dot when only the flag is known. A collapsed folder shows its chats'
     total. The title steps up to medium weight so the row reads unread
     even before the eye reaches its end. */
  const unreadCount = readUnreadBadgeCount(node, isFolder, isExpanded);
  const showUnreadDot = Boolean(
    unreadCount === 0 &&
    (node.has_unread_generated_reply ||
      (isFolder && node.has_unread_generated_descendant && !isExpanded)),
  );
  const isUnread = unreadCount > 0 || showUnreadDot;
  const unreadBadge =
    unreadCount > 0 ? (
      <UnreadCountBadge
        count={unreadCount}
        color={highlightColor}
        fontSize={fontSize}
      />
    ) : showUnreadDot ? (
      <UnreadDot color={selected ? `var(--pupu-explorer-row-ink, ${highlightColor})` : highlightColor} />
    ) : null;
  const showPostfix = Boolean(node.postfix) && !isUnread;
  const labelWeight = isUnread ? 500 : undefined;
  const hasPrefixVisual = Boolean(showPrefixSpinner || node.prefix_icon);

  return (
    <div
      ref={combinedRef}
      onClick={handleClick}
      onContextMenu={handleContextMenu}
      onMouseDown={handleMouseDown}
      onMouseEnter={() => {
        setHovered(true);
        checkOverflow();
        if (onHoverRow) onHoverRow(node.id);
      }}
      onMouseLeave={() => {
        setHovered(false);
        setPressed(false);
        clearOverflow();
      }}
      onMouseUp={() => setPressed(false)}
      style={{
        position: "relative",
        display: "flex",
        alignItems: "center",
        height: isSource ? 0 : rowHeight,
        opacity: isSource ? 0 : 1,
        overflow: isSource ? "hidden" : "visible",
        paddingLeft: isSource ? 0 : depth * INDENT,
        paddingRight: isSource ? 0 : 8,
        gap: 4,
        fontSize,
        fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
        fontWeight: 400,
        "--pupu-explorer-row-ink": rowInk,
        color: selected ? `var(--pupu-explorer-row-ink, ${colors.color})` : colors.color,
        cursor: "pointer",
        userSelect: "none",
        WebkitUserSelect: "none",
        borderRadius: rowRadius,
        transition: "opacity 0.15s ease, height 0.15s ease, padding 0.15s ease",
        ...node.style,
      }}
    >
      {/* ── active (selected) background ──────────────── */}
      <span
        aria-hidden="true"
        style={{
          position: "absolute",
          top: 0,
          bottom: 0,
          left: depth * INDENT + 3,
          right: 3,
          borderRadius: rowRadius,
          backgroundColor: selectionBg,
          opacity: selected ? 1 : 0,
          transition: "opacity 0.15s ease",
          pointerEvents: "none",
          zIndex: 0,
        }}
      />

      {/* ── hover / press background ─────────────────── */}
      <span
        aria-hidden="true"
        style={{
          position: "absolute",
          top: pressed ? 1 : 0,
          bottom: pressed ? 1 : 0,
          left: pressed ? depth * INDENT + 4 : depth * INDENT + 3,
          right: pressed ? 4 : 3,
          borderRadius: pressed ? Math.max(rowRadius - 1, 2) : rowRadius,
          backgroundColor: pressed ? activeBg : hoverBg,
          transform: showBg ? "scale(1)" : "scale(0.97, 0)",
          opacity: showBg ? 1 : 0,
          transition: showBg
            ? "transform 0.2s cubic-bezier(0.2,0.9,0.3,1), opacity 0.15s ease, top 0.1s ease, bottom 0.1s ease, left 0.1s ease, right 0.1s ease, border-radius 0.1s ease"
            : "transform 0.18s cubic-bezier(0.4,0,1,1), opacity 0.12s ease",
          pointerEvents: "none",
          zIndex: 0,
        }}
      />

      {/* ── expand / collapse icon ───────────────────── */}
      {/* Locked-expanded folders (e.g. a non-collapsible root) never toggle —
          hide the chevron entirely and drop the pointer affordance on this
          zone so it doesn't read as an interactive control. */}
      <span
        style={{
          position: "relative",
          zIndex: 1,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          width: 18,
          height: 18,
          flexShrink: 0,
          opacity: showFull ? 0 : isFolder && !isLockedExpanded ? 0.7 : 0,
          cursor: isFolder && isLockedExpanded ? "default" : undefined,
          transition:
            "transform 0.2s cubic-bezier(0.32,1,0.32,1), opacity 0.15s ease",
        }}
      >
        {!(isFolder && isLockedExpanded) && (
          <Icon src={expandIcon} color={iconInk} style={{ width: 14, height: 14 }} />
        )}
      </span>

      {/* ── prefix icon / generating spinner ─────────── */}
      {hasPrefixVisual && (
        <span
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            flexShrink: 0,
            opacity: showFull ? 0 : 1,
            transition: "opacity 0.15s ease",
          }}
        >
          {showPrefixSpinner ? (
            <ArcSpinner size={iconSize} color={iconInk} stroke_width={2} track_opacity={0.18} />
          ) : typeof node.prefix_render === "function" ? (
            /* A caller-drawn mark at the icon's size (an Agent's avatar). */
            node.prefix_render(iconSize)
          ) : node.prefix_icon ? (
            <Icon
              src={node.prefix_icon}
              color={iconInk}
              style={{ width: iconSize, height: iconSize }}
            />
          ) : (
            <span
              aria-hidden="true"
              style={{
                width: iconSize,
                height: iconSize,
              }}
            />
          )}
        </span>
      )}

      {/* ── prefix text ──────────────────────────────── */}
      {node.prefix && (
        <span
          style={{
            position: "relative",
            zIndex: 1,
            flexShrink: 0,
            opacity: showFull ? 0 : 0.65,
            fontSize: fontSize - 1,
            transition: "opacity 0.15s ease",
          }}
        >
          {node.prefix}
        </span>
      )}

      {/* ── label ────────────────────────────────────── */}
      {node.custom_label ? (
        <span
          ref={labelRef}
          style={{
            position: "relative",
            zIndex: 1,
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
          }}
        >
          {node.custom_label}
        </span>
      ) : (
        <span
          ref={labelRef}
          style={{
            position: "relative",
            zIndex: 1,
            flex: 1,
            minWidth: 0,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            fontWeight: labelWeight,
            opacity: showFull ? 0 : 1,
            transition: "opacity 0.15s ease",
          }}
        >
          {node.label}
        </span>
      )}

      {/* ── unread mark (#597, #484) ──────────────────── */}
      {unreadBadge && (
        <span
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            flexShrink: 0,
            opacity: showFull ? 0 : 1,
            transition: "opacity 0.15s ease",
          }}
        >
          {unreadBadge}
        </span>
      )}

      {/* ── postfix text ─────────────────────────────── */}
      {showPostfix && (
        <span
          style={{
            position: "relative",
            zIndex: 1,
            flexShrink: 0,
            /* #484: 0.4 read too faint; 0.6 is the faint label step. */
            opacity: showFull ? 0 : 0.6,
            fontSize: fontSize - 1,
            transition: "opacity 0.15s ease",
          }}
        >
          {node.postfix}
        </span>
      )}

      {/* ── postfix icon ─────────────────────────────── */}
      {node.postfix_icon && (
        <span
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            flexShrink: 0,
            opacity: showFull ? 0 : 1,
            transition: "opacity 0.15s ease",
          }}
        >
          <Icon
            src={node.postfix_icon}
            color={iconInk}
            style={{ width: iconSize, height: iconSize }}
          />
        </span>
      )}

      {/* ── trailing slot ─────────────────────────────── */}
      {/* Consumer-supplied element rendered at the row's right end, after all
          built-in badges. Interactions inside it must never trigger the
          row's select/expand (stopPropagation) and must never start a row
          drag (data-explorer-drag-disabled is already in DRAG_BLOCK_SELECTOR,
          matched by shouldSkipRowDragStart). Not duplicated into the ghost
          overlay below — that overlay is a plain label tooltip, and cloning
          interactive trailing content into a second portal would mint
          duplicate interactive elements. */}
      {node.trailing && (
        <span
          data-explorer-drag-disabled="true"
          onClick={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          style={{
            position: "relative",
            zIndex: 1,
            display: "flex",
            alignItems: "center",
            flexShrink: 0,
          }}
        >
          {node.trailing}
        </span>
      )}

      {/* ── ghost overlay for truncated labels ───────── */}
      {showFull &&
        ghostRect &&
        ReactDOM.createPortal(
          <div
            data-testid="explorer-label-preview"
            style={{
              /* The full title of a truncated row (#484). It runs past the
                 list's edge over whatever sits beside it, so it is drawn as
                 a small floating card: an opaque surface from the row's
                 indent, as wide as the title needs (at least the row, at
                 most the window), with the row's corner and a soft shadow. */
              position: "fixed",
              top: ghostRect.top,
              left: ghostRect.left + depth * INDENT,
              minWidth: Math.max(0, ghostRect.right - ghostRect.left - depth * INDENT),
              maxWidth: Math.max(0, window.innerWidth - ghostRect.left - depth * INDENT - 8),
              width: "max-content",
              boxSizing: "border-box",
              height: ghostRect.height,
              display: "flex",
              alignItems: "center",
              paddingLeft: 0,
              paddingRight: 10,
              gap: 4,
              fontSize,
              fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
              fontWeight: 400,
              color: colors.color,
              backgroundColor: isDark
                ? "var(--pupu-surface, #2c2c2e)"
                : "var(--pupu-surface, #ffffff)",
              border: isDark
                ? "1px solid rgba(255,255,255,0.08)"
                : "1px solid rgba(0,0,0,0.06)",
              boxShadow: isDark
                ? "0 4px 16px rgba(0,0,0,0.4)"
                : "0 4px 16px rgba(0,0,0,0.08)",
              borderRadius: rowRadius,
              overflow: "hidden",
              whiteSpace: "nowrap",
              pointerEvents: "none",
              /* Resolved per mount point — see resolveLabelPreviewLayer. Both
                 values come from layer/z_layers.js; neither is a literal. */
              zIndex: ghostRect.zIndex,
            }}
          >
            <span
              style={{
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                width: 18,
                height: 18,
                flexShrink: 0,
                opacity: isFolder ? 0.7 : 0,
              }}
            >
              <Icon src={expandIcon} style={{ width: 14, height: 14 }} />
            </span>
            {hasPrefixVisual && (
              <span
                style={{
                  position: "relative",
                  display: "flex",
                  alignItems: "center",
                  flexShrink: 0,
                }}
              >
                {showPrefixSpinner ? (
                  <ArcSpinner
                    size={iconSize}
                    stroke_width={2}
                    track_opacity={0.18}
                  />
                ) : typeof node.prefix_render === "function" ? (
                  node.prefix_render(iconSize)
                ) : node.prefix_icon ? (
                  <Icon
                    src={node.prefix_icon}
                    style={{ width: iconSize, height: iconSize }}
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    style={{
                      width: iconSize,
                      height: iconSize,
                    }}
                  />
                )}
              </span>
            )}
            {node.prefix && (
              <span
                style={{
                  flexShrink: 0,
                  opacity: 0.5,
                  fontSize: fontSize - 1,
                }}
              >
                {node.prefix}
              </span>
            )}
            <span
              style={{
                minWidth: 0,
                overflow: "hidden",
                textOverflow: "ellipsis",
                fontWeight: labelWeight,
              }}
            >
              {node.label}
            </span>
            {unreadBadge}
            {showPostfix && (
              <span
                style={{
                  flexShrink: 0,
                  opacity: 0.4,
                  fontSize: fontSize - 1,
                }}
              >
                {node.postfix}
              </span>
            )}
            {node.postfix_icon && (
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexShrink: 0,
                }}
              >
                <Icon
                  src={node.postfix_icon}
                  style={{ width: iconSize, height: iconSize }}
                />
              </span>
            )}
          </div>,
          ghostRect.portalHost,
        )}
    </div>
  );
};

/* Memo equality (switch-chain incrementalization Task 3): identity-stable row
   objects must translate into skipped re-renders. All props compare with
   Object.is EXCEPT activeNodeId / contextMenuNodeId, which change globally on
   every selection / context-menu move: for those, only this row's DERIVED
   state matters — is it the active row, is a context menu open, is it the
   context-menu target. */
const explorerRowPropsAreEqual = (prev, next) => {
  for (const key of Object.keys(next)) {
    if (key === "activeNodeId" || key === "contextMenuNodeId") continue;
    if (!Object.is(prev[key], next[key])) return false;
  }

  const prevActive = prev.activeNodeId != null && prev.node.id === prev.activeNodeId;
  const nextActive = next.activeNodeId != null && next.node.id === next.activeNodeId;
  if (prevActive !== nextActive) return false;

  const prevMenuOpen = prev.contextMenuNodeId != null;
  const nextMenuOpen = next.contextMenuNodeId != null;
  if (prevMenuOpen !== nextMenuOpen) return false;
  const prevMenuTarget = prevMenuOpen && prev.node.id === prev.contextMenuNodeId;
  const nextMenuTarget = nextMenuOpen && next.node.id === next.contextMenuNodeId;
  if (prevMenuTarget !== nextMenuTarget) return false;

  return true;
};

const ExplorerRow = React.memo(ExplorerRowBase, explorerRowPropsAreEqual);

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  ExplorerBranch — recursively renders tree nodes with level indicator lines                                                  */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

const ExplorerBranch = ({
  childKeys,
  nodeMap,
  depth,
  isDark,
  colors,
  fontSize,
  expanded,
  onToggle,
  draggable,
  isDragging,
  sourceId,
  registerRowRef,
  onDragStart,
  onHoverRow,
  activeNodeId,
  contextMenuNodeId,
  highlightColor,
  lockedExpandedIds,
  rowHeight,
  rowRadius,
  rowHover,
  customHighlight,
}) => {
  return childKeys.map((key) => {
    const data = nodeMap[key];
    if (!data) return null;
    const node = composeRowNode(key, data);
    const type = getNodeType(data);
    const isFolder = type === "folder";
    const hasChildren = data.children && data.children.length > 0;
    const isOpen = !!expanded[key];
    const isSource = isDragging && sourceId === key;
    const isLockedExpanded = Boolean(
      lockedExpandedIds && lockedExpandedIds.has(key),
    );

    return (
      <React.Fragment key={key}>
        <ExplorerRow
          node={node}
          depth={depth}
          isDark={isDark}
          colors={colors}
          fontSize={fontSize}
          isExpanded={isOpen}
          onToggle={onToggle}
          draggable={draggable}
          isSource={isSource}
          registerRowRef={registerRowRef}
          onDragStart={onDragStart}
          onHoverRow={onHoverRow}
          activeNodeId={activeNodeId}
          contextMenuNodeId={contextMenuNodeId}
          customHighlight={customHighlight}
          highlightColor={highlightColor}
          isLockedExpanded={isLockedExpanded}
          rowHeight={rowHeight}
          rowRadius={rowRadius}
          rowHover={rowHover}
        />
        {isFolder && (
          <AnimatedChildren
            open={isOpen}
            skipAnimation={isDragging}
            /* 收起的 folder 子树不再常驻 DOM(实测占过半页面节点),
               收起动画播完即卸载,展开时先挂载再做高度动画 */
            unmountWhenClosed
          >
            <div style={{ position: "relative" }}>
              {hasChildren && (
                <span
                  aria-hidden="true"
                  style={{
                    position: "absolute",
                    top: 0,
                    bottom: 0,
                    left: depth * INDENT + LINE_LEFT,
                    width: 1,
                    backgroundColor: isDark
                      ? "rgba(255,255,255,0.10)"
                      : "rgba(0,0,0,0.08)",
                    borderRadius: 1,
                    pointerEvents: "none",
                    zIndex: 0,
                  }}
                />
              )}
              {hasChildren && (
                <ExplorerBranch
                  childKeys={data.children}
                  nodeMap={nodeMap}
                  depth={depth + 1}
                  isDark={isDark}
                  colors={colors}
                  fontSize={fontSize}
                  expanded={expanded}
                  onToggle={onToggle}
                  draggable={draggable}
                  isDragging={isDragging}
                  sourceId={sourceId}
                  registerRowRef={registerRowRef}
                  onDragStart={onDragStart}
                  onHoverRow={onHoverRow}
                  activeNodeId={activeNodeId}
                  contextMenuNodeId={contextMenuNodeId}
                  customHighlight={customHighlight}
                  highlightColor={highlightColor}
                  rowHeight={rowHeight}
                  rowRadius={rowRadius}
                  rowHover={rowHover}
                  lockedExpandedIds={lockedExpandedIds}
                />
              )}
            </div>
          </AnimatedChildren>
        )}
      </React.Fragment>
    );
  });
};

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  DropIndicator — Figma-style line or folder highlight                                                                        */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

const DropIndicator = ({
  dropTarget,
  rowRefs,
  containerRef,
  isDark,
  highlightColor,
}) => {
  if (!dropTarget || !containerRef.current) return null;

  const containerRect = containerRef.current.getBoundingClientRect();
  const targetEl = rowRefs.current.get(dropTarget.targetId);
  if (!targetEl) return null;
  const targetRect = targetEl.getBoundingClientRect();

  const accent = isDark
    ? colorWithAlpha(highlightColor, 0.85)
    : colorWithAlpha(highlightColor, 0.75);

  /* ── folder highlight (drop-inside) ────────────────── */
  if (dropTarget.type === "inside") {
    const top = targetRect.top - containerRect.top;
    const folderDepth = (dropTarget.depth ?? 1) - 1;
    return (
      <div
        style={{
          position: "absolute",
          top,
          left: folderDepth * INDENT + 3,
          right: 3,
          height: targetRect.height,
          backgroundColor: isDark
            ? colorWithAlpha(highlightColor, 0.12)
            : colorWithAlpha(highlightColor, 0.09),
          borderRadius: 5,
          pointerEvents: "none",
          zIndex: 10,
        }}
      />
    );
  }

  /* ── line indicator (before / after) ───────────────── */
  const lineY =
    dropTarget.type === "before"
      ? targetRect.top - containerRect.top
      : targetRect.bottom - containerRect.top;
  const indentLeft = (dropTarget.depth ?? 0) * INDENT + LINE_LEFT;

  return (
    <>
      {/* circle at line start */}
      <ShadowSurface as="span"
        aria-hidden="true"
        style={{
          position: "absolute",
          top: lineY - 3,
          left: indentLeft - 3,
          width: 6,
          height: 6,
          borderRadius: "50%",
          backgroundColor: accent,
          pointerEvents: "none",
          zIndex: 11,
          boxShadow: isDark
            ? `0 0 4px ${colorWithAlpha(highlightColor, 0.4)}`
            : `0 0 3px ${colorWithAlpha(highlightColor, 0.25)}`,
        }}
      />
      {/* line */}
      <ShadowSurface as="span"
        aria-hidden="true"
        style={{
          position: "absolute",
          top: lineY - 1,
          left: indentLeft,
          right: 8,
          height: 2,
          borderRadius: 1,
          backgroundColor: accent,
          pointerEvents: "none",
          zIndex: 10,
          boxShadow: isDark
            ? `0 0 4px ${colorWithAlpha(highlightColor, 0.35)}`
            : `0 0 3px ${colorWithAlpha(highlightColor, 0.2)}`,
        }}
      />
    </>
  );
};

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  BackgroundIndicator — scope highlight with smooth animation                                                                 */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

const BackgroundIndicator = React.memo(
  ({ top, height, left, visible, isDark }) => {
    const elRef = useRef(null);
    const wasVisibleRef = useRef(false);

    useEffect(() => {
      const el = elRef.current;
      if (!el) return;

      if (!visible) {
        el.style.opacity = "0";
        wasVisibleRef.current = false;
        return;
      }

      if (!wasVisibleRef.current) {
        /* first appearance — jump to position, fade in */
        el.style.transition = "opacity 0.2s ease";
        el.style.top = `${top}px`;
        el.style.height = `${height}px`;
        el.style.left = `${left}px`;
        /* force reflow so position is applied before opacity changes */
        el.getBoundingClientRect();
        el.style.opacity = "1";
        /* re-enable position transitions on next frame */
        requestAnimationFrame(() => {
          if (elRef.current) {
            elRef.current.style.transition =
              "top 0.22s cubic-bezier(0.25, 1, 0.5, 1), " +
              "height 0.22s cubic-bezier(0.25, 1, 0.5, 1), " +
              "left 0.22s cubic-bezier(0.25, 1, 0.5, 1), " +
              "opacity 0.18s ease";
          }
        });
        wasVisibleRef.current = true;
      } else {
        /* already visible — smoothly animate to new position */
        el.style.top = `${top}px`;
        el.style.height = `${height}px`;
        el.style.left = `${left}px`;
      }
    }, [top, height, left, visible]);

    return (
      <div
        ref={elRef}
        aria-hidden="true"
        data-testid="explorer-scope-indicator"
        style={{
          position: "absolute",
          left: 4,
          right: 0,
          top: 0,
          height: 0,
          opacity: 0,
          backgroundColor: isDark
            ? "rgba(255,255,255,0.035)"
            : "rgba(0,0,0,0.064)",
          borderRadius: 7,
          pointerEvents: "none",
          zIndex: 0,
          willChange: "top, height, left, opacity",
        }}
      />
    );
  },
);

/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
/*  Explorer — the main container with custom Figma-style DnD                                                                   */
/* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

const Explorer = ({
  data = {},
  root: rootProp = [],
  row_height = ROW_HEIGHT,
  row_radius = 5,
  default_expanded,
  draggable = false,
  on_reorder,
  style,
  active_node_id,
  context_menu_node_id,
  locked_expanded,
  row_hover = true,
  /* The box drawn around a hovered row's folder scope, behind the row's
     own wash. A one-level list (the side menu's chats and Teams, #484) has
     no scope to show, so the box only doubled the row's highlight: pass
     false and the row's wash is the one highlight. */
  scope_highlight = true,
  /* ── external drag-in (issue #232) ───────────────────
     A drag that STARTED somewhere else — the skill organizer's unfiled
     column — and may land here. The source owns the pointer; this Explorer
     only hit-tests it, shows the same drop indicator an internal drag gets,
     and reports where it landed.
       external_drag: { active, nodeId, node }
       on_external_drop: (nodeId, { map, root }) => void
     Both default to absent, and every code path below is gated on
     `external_drag?.active`, so the five existing consumers are untouched. */
  external_drag = null,
  on_external_drop,
  /* Optional replacement for the built-in hover wash. Called with the rows
     in VISIBLE order so a consumer can drive its own indicator — the command
     palette passes SlidingHighlight, keeping the gliding pill it has always
     had instead of inheriting the per-row scale/opacity block. Pair it with
     row_hover={false}: that already suppresses both the per-row wash and the
     scope box, so there is no second suppression switch to keep in sync. */
  render_highlight,
  /* Optional handle onto this Explorer's expansion state, for a consumer that
     drives the tree from the keyboard (the command palette's arrow keys).
     Expansion stays owned here — this only hands out the verbs, so no consumer
     has to mirror the state to use them. Populated with
     { toggle, expand, collapse, isExpanded }. */
  expand_ref,
  /* Optional: called with a row's id when the pointer enters it, for a
     consumer that drives its own indicator (render_highlight) from hover.
     Fires for built-in and custom rows alike — the command palette's folder
     rows are built-in, and without this its pill stood still while the
     pointer crossed them. Absent for the other consumers, whose hover is the
     wash Explorer paints itself. */
  on_hover_row,
}) => {
  const { theme, onThemeMode } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";
  const highlightColor = themeHighlightColor(theme);

  /* ── flat store: { map, root } ─────────────────────── */
  const [store, setStore] = useState(() => ({
    map: { ...data },
    root: [...rootProp],
  }));
  useEffect(() => {
    setStore({ map: { ...data }, root: [...rootProp] });
  }, [data, rootProp]);

  /* ── expanded state ────────────────────────────────── */
  /* Locked-expanded ids (e.g. a non-collapsible root) always start expanded,
     regardless of default_expanded — same read-once-at-mount contract as
     default_expanded itself; there is no live-resync effect. */
  const [expanded, setExpanded] = useState(() => {
    const base = {};
    if (default_expanded === true) {
      for (const [key, node] of Object.entries(data)) {
        if (getNodeType(node) === "folder") base[key] = true;
      }
    } else if (Array.isArray(default_expanded)) {
      for (const id of default_expanded) base[id] = true;
    }
    if (Array.isArray(locked_expanded)) {
      for (const id of locked_expanded) base[id] = true;
    }
    return base;
  });

  /* Identity-stable when locked_expanded is omitted (existing consumers):
     [locked_expanded] deps to [undefined] forever, so this computes once. */
  const lockedExpandedIds = useMemo(
    () => new Set(Array.isArray(locked_expanded) ? locked_expanded : []),
    [locked_expanded],
  );

  const toggleExpand = useCallback(
    (id) => {
      if (lockedExpandedIds.has(id)) return;
      setExpanded((prev) => ({ ...prev, [id]: !prev[id] }));
    },
    [lockedExpandedIds],
  );

  /* Hand the expansion verbs to a keyboard-driving consumer. Assigned during
     render rather than in an effect so the first keypress after mount already
     finds them; `expandedRef` keeps isExpanded honest between renders. */
  if (expand_ref) {
    expand_ref.current = {
      toggle: toggleExpand,
      expand: (id) => {
        if (lockedExpandedIds.has(id)) return;
        setExpanded((prev) => (prev[id] ? prev : { ...prev, [id]: true }));
      },
      collapse: (id) => {
        if (lockedExpandedIds.has(id)) return;
        setExpanded((prev) => (prev[id] ? { ...prev, [id]: false } : prev));
      },
      isExpanded: (id) => !!expandedRef.current[id],
    };
  }

  /* ── sizing / colors ───────────────────────────────── */
  const fontSize = style?.fontSize ?? 14;
  const containerWidth = style?.width ?? 260;
  const colors = useMemo(() => {
    const bg = theme?.backgroundColor ?? (isDark ? "#1E1E1E" : "#FFFFFF");
    const color = theme?.color ?? (isDark ? "#CCC" : "#222");
    return { bg, color };
  }, [isDark, theme]);

  /* ── refs ───────────────────────────────────────────── */
  const containerRef = useRef(null);
  const rowRefsMap = useRef(new Map());
  const ghostRef = useRef(null);

  const expandedRef = useRef(expanded);
  expandedRef.current = expanded;
  const storeRef = useRef(store);
  storeRef.current = store;
  const onReorderRef = useRef(on_reorder);
  onReorderRef.current = on_reorder;
  const onExternalDropRef = useRef(on_external_drop);
  onExternalDropRef.current = on_external_drop;
  const externalDragRef = useRef(external_drag);
  externalDragRef.current = external_drag;

  const registerRowRef = useCallback((id, el) => {
    if (el) rowRefsMap.current.set(id, el);
    else rowRefsMap.current.delete(id);
  }, []);

  /* ── visible items ─────────────────────────────────── */
  const visibleItems = useMemo(
    () => collectVisibleItems(store.root, store.map, expanded),
    [store, expanded],
  );
  const visibleItemsRef = useRef(visibleItems);
  visibleItemsRef.current = visibleItems;

  /* Rows in visible order, for `render_highlight`. Shaped like a React ref so
     it drops straight into SlidingHighlight, but `current` is a GETTER: the
     highlight renders as a child of this container, so its effects run before
     this component's, and any array snapshot handed over would be one commit
     stale on exactly the renders that matter. Reading through the getter is
     always current, and the arrays are one screen of rows. */
  const highlightRowRefs = useRef(null);
  if (!highlightRowRefs.current) {
    highlightRowRefs.current = {
      get current() {
        return visibleItemsRef.current.map(
          (item) => rowRefsMap.current.get(item.id) || null,
        );
      },
    };
  }
  const visibleIds = useMemo(
    () => visibleItems.map((item) => item.id),
    [visibleItems],
  );

  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */
  /*  Custom drag-and-drop state machine                   */
  /* ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ */

  const [dragState, setDragState] = useState({
    isDragging: false,
    sourceId: null,
    dropTarget: null,
  });

  const dragInternals = useRef({
    phase: "idle", // "idle" | "pending" | "dragging"
    sourceId: null,
    startX: 0,
    startY: 0,
    collapsedOnDrag: null,
  });

  const dropTargetRef = useRef(null);
  const autoExpandTimer = useRef(null);
  const autoExpandTargetRef = useRef(null);

  /* ── hover indicator state ─────────────────────────── */
  const [hoveredId, setHoveredId] = useState(null);
  const [indicator, setIndicator] = useState({
    top: 0,
    height: 0,
    left: 4,
    visible: false,
  });

  /* Read through a ref so the callback handed to every row keeps one
     identity however often the consumer's function changes — rows are
     memoised on it. */
  const onHoverRowRef = useRef(on_hover_row);
  onHoverRowRef.current = on_hover_row;
  const handleHoverRow = useCallback((id) => {
    setHoveredId(id);
    if (onHoverRowRef.current) onHoverRowRef.current(id);
  }, []);

  /* When a context menu is open, lock the highlight on that node */
  const effectiveHoveredId = context_menu_node_id || hoveredId;

  /* recompute indicator position when hover / structure changes */
  useEffect(() => {
    if (!effectiveHoveredId || dragState.isDragging) {
      setIndicator((prev) =>
        prev.visible ? { ...prev, visible: false } : prev,
      );
      return;
    }

    const scopeIds = collectScopeIds(
      effectiveHoveredId,
      store.map,
      store.root,
      expanded,
    );
    if (!scopeIds || scopeIds.length === 0) {
      setIndicator((prev) =>
        prev.visible ? { ...prev, visible: false } : prev,
      );
      return;
    }

    /* compute scope root depth for left indent */
    const scopeRootId = scopeIds[0];
    const scopeDepth = findDepthFlat(store.map, store.root, scopeRootId);
    const scopeLeft = scopeDepth * INDENT;

    const containerRect = containerRef.current?.getBoundingClientRect();
    if (!containerRect) return;

    let minTop = Infinity;
    let maxBottom = -Infinity;

    for (const id of scopeIds) {
      const el = rowRefsMap.current.get(id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      if (rect.height === 0) continue;
      if (rect.top < minTop) minTop = rect.top;
      if (rect.bottom > maxBottom) maxBottom = rect.bottom;
    }

    if (minTop === Infinity) {
      setIndicator((prev) =>
        prev.visible ? { ...prev, visible: false } : prev,
      );
      return;
    }

    setIndicator({
      top: minTop - containerRect.top - 3,
      height: maxBottom - minTop + 6,
      left: scopeLeft,
      visible: true,
    });
  }, [effectiveHoveredId, store, expanded, dragState.isDragging]);

  /* ── clear auto-expand timer ─────────────────────────── */
  const clearAutoExpand = useCallback(() => {
    if (autoExpandTimer.current) {
      clearTimeout(autoExpandTimer.current);
      autoExpandTimer.current = null;
    }
    autoExpandTargetRef.current = null;
  }, []);

  /* ── row mousedown: enter "pending" phase ────────────── */
  const handleRowDragStart = useCallback((e, id) => {
    dragInternals.current = {
      phase: "pending",
      sourceId: id,
      startX: e.clientX,
      startY: e.clientY,
      collapsedOnDrag: null,
    };
  }, []);

  /* ── begin actual drag (threshold exceeded) ──────────── */
  const beginDrag = useCallback((sourceId) => {
    dragInternals.current.phase = "dragging";

    /* collapse the dragged folder */
    const node = storeRef.current.map[sourceId];
    if (getNodeType(node) === "folder" && expandedRef.current[sourceId]) {
      dragInternals.current.collapsedOnDrag = sourceId;
      setExpanded((prev) => ({ ...prev, [sourceId]: false }));
    }

    setDragState({ isDragging: true, sourceId, dropTarget: null });

    /* set drag cursor and prevent text selection */
    document.body.style.cursor = "grabbing";
    document.body.style.userSelect = "none";
    document.body.style.WebkitUserSelect = "none";
  }, []);

  /* ── update drag (every mousemove) ───────────────────── */
  const updateDrag = useCallback(
    (clientX, clientY) => {
      /* position ghost via ref (avoids re-render) */
      if (ghostRef.current) {
        ghostRef.current.style.transform = `translate(${clientX + 16}px, ${clientY - row_height / 2}px)`;
      }

      /* compute drop target */
      if (!containerRef.current) return;
      const containerRect = containerRef.current.getBoundingClientRect();
      const target = computeDropTarget(
        clientX,
        clientY,
        dragInternals.current.sourceId,
        visibleItemsRef.current,
        rowRefsMap.current,
        containerRect.left,
      );

      /* validate: no self-drop or drop into own subtree */
      if (
        target &&
        (target.targetId === dragInternals.current.sourceId ||
          isDescendantOf(
            storeRef.current.map,
            dragInternals.current.sourceId,
            target.targetId,
          ))
      ) {
        dropTargetRef.current = null;
        setDragState((prev) => ({ ...prev, dropTarget: null }));
        clearAutoExpand();
        return;
      }

      dropTargetRef.current = target;
      setDragState((prev) => ({ ...prev, dropTarget: target }));

      /* auto-expand folders on sustained hover */
      if (target && target.type === "inside") {
        const folderId = target.targetId;
        if (
          autoExpandTargetRef.current !== folderId &&
          !expandedRef.current[folderId]
        ) {
          clearAutoExpand();
          autoExpandTargetRef.current = folderId;
          autoExpandTimer.current = setTimeout(() => {
            setExpanded((prev) => ({ ...prev, [folderId]: true }));
            autoExpandTargetRef.current = null;
          }, AUTO_EXPAND_DELAY);
        }
      } else {
        clearAutoExpand();
      }
    },
    [clearAutoExpand, row_height],
  );

  /* ── end drag ────────────────────────────────────────── */
  const endDrag = useCallback(
    (perform = true) => {
      clearAutoExpand();

      const { sourceId, collapsedOnDrag } = dragInternals.current;
      const currentDropTarget = dropTargetRef.current;

      if (perform && currentDropTarget && sourceId) {
        const result = performDrop(
          storeRef.current,
          sourceId,
          currentDropTarget,
          expandedRef,
        );
        if (result) {
          setStore(result);
          if (onReorderRef.current)
            onReorderRef.current(result.map, result.root);

          /* auto-expand folder when dropped inside */
          if (currentDropTarget.type === "inside") {
            setExpanded((prev) => ({
              ...prev,
              [currentDropTarget.targetId]: true,
            }));
          }
        }
      }

      /* restore collapsed folder */
      if (collapsedOnDrag) {
        setExpanded((prev) => ({ ...prev, [collapsedOnDrag]: true }));
      }

      /* reset everything */
      dragInternals.current = {
        phase: "idle",
        sourceId: null,
        startX: 0,
        startY: 0,
        collapsedOnDrag: null,
      };
      dropTargetRef.current = null;
      setDragState({ isDragging: false, sourceId: null, dropTarget: null });

      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      document.body.style.WebkitUserSelect = "";
    },
    [clearAutoExpand],
  );

  /* ── global mouse / key listeners ────────────────────── */
  useEffect(() => {
    if (!draggable) return;

    const handleMouseMove = (e) => {
      const d = dragInternals.current;
      if (d.phase === "pending") {
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;
        if (Math.sqrt(dx * dx + dy * dy) >= DRAG_THRESHOLD) {
          beginDrag(d.sourceId);
          /* position ghost on the very first frame */
          requestAnimationFrame(() => {
            if (ghostRef.current) {
              ghostRef.current.style.transform = `translate(${e.clientX + 16}px, ${e.clientY - row_height / 2}px)`;
            }
          });
        }
      } else if (d.phase === "dragging") {
        updateDrag(e.clientX, e.clientY);
      }
    };

    const handleMouseUp = () => {
      const d = dragInternals.current;
      if (d.phase === "dragging") {
        endDrag(true);
      } else if (d.phase === "pending") {
        dragInternals.current.phase = "idle";
      }
    };

    const handleKeyDown = (e) => {
      if (e.key === "Escape" && dragInternals.current.phase === "dragging") {
        endDrag(false);
      }
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [draggable, beginDrag, updateDrag, endDrag, row_height]);

  /* ── external drag-in listeners (issue #232) ─────────
     Deliberately a SECOND effect rather than a branch inside the one above:
     the internal machine stays exactly as it was, and this one is inert
     unless a source outside the tree says it is dragging. `dragState` is
     shared so the drop indicator and the drag-time pointerEvents lock come
     for free; sourceId stays null, which is also what keeps the drag ghost
     (rendered on sourceNode) out of it — the external source draws its own. */
  useEffect(() => {
    if (!external_drag?.active) return undefined;

    const clearExternal = () => {
      clearAutoExpand();
      dropTargetRef.current = null;
      setDragState({ isDragging: false, sourceId: null, dropTarget: null });
    };

    const handleMouseMove = (e) => {
      const container = containerRef.current;
      if (!container) return;
      const containerRect = container.getBoundingClientRect();

      /* Outside our bounds is NOT a drop — computeDropTarget's "below every
         row" fallback would otherwise file the node while the pointer is
         still parked over the source column. */
      if (
        e.clientX < containerRect.left ||
        e.clientX > containerRect.right ||
        e.clientY < containerRect.top ||
        e.clientY > containerRect.bottom
      ) {
        if (dropTargetRef.current) clearExternal();
        return;
      }

      /* When the incoming node is already in this tree the gesture is a move,
         so it hit-tests exactly like an internal drag: its own row is skipped
         and its own subtree is not a legal destination. */
      const incomingId = externalDragRef.current?.nodeId || null;
      const knownId = incomingId && storeRef.current.map[incomingId]
        ? incomingId
        : null;
      const target = computeDropTarget(
        e.clientX,
        e.clientY,
        knownId,
        visibleItemsRef.current,
        rowRefsMap.current,
        containerRect.left,
      );
      if (
        target &&
        knownId &&
        (target.targetId === knownId ||
          isDescendantOf(storeRef.current.map, knownId, target.targetId))
      ) {
        if (dropTargetRef.current) clearExternal();
        return;
      }
      dropTargetRef.current = target;
      setDragState({ isDragging: true, sourceId: null, dropTarget: target });

      if (target && target.type === "inside") {
        const folderId = target.targetId;
        if (
          autoExpandTargetRef.current !== folderId &&
          !expandedRef.current[folderId]
        ) {
          clearAutoExpand();
          autoExpandTargetRef.current = folderId;
          autoExpandTimer.current = setTimeout(() => {
            setExpanded((prev) => ({ ...prev, [folderId]: true }));
            autoExpandTargetRef.current = null;
          }, AUTO_EXPAND_DELAY);
        }
      } else {
        clearAutoExpand();
      }
    };

    const handleMouseUp = () => {
      const target = dropTargetRef.current;
      const drag = externalDragRef.current;
      clearExternal();
      if (!target || !drag?.nodeId) return;

      const result = performExternalDrop(
        storeRef.current,
        drag.nodeId,
        drag.node || { id: drag.nodeId, label: drag.nodeId, type: "file" },
        target,
        expandedRef,
      );
      if (!result) return;

      setStore(result);
      if (target.type === "inside") {
        setExpanded((prev) => ({ ...prev, [target.targetId]: true }));
      }
      if (onExternalDropRef.current) {
        onExternalDropRef.current(drag.nodeId, result);
      }
      if (onReorderRef.current) onReorderRef.current(result.map, result.root);
    };

    const handleKeyDown = (e) => {
      if (e.key === "Escape") clearExternal();
    };

    document.addEventListener("mousemove", handleMouseMove);
    document.addEventListener("mouseup", handleMouseUp);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("mousemove", handleMouseMove);
      document.removeEventListener("mouseup", handleMouseUp);
      document.removeEventListener("keydown", handleKeyDown);
      clearExternal();
    };
  }, [external_drag?.active, clearAutoExpand]);

  /* ── drag ghost data ───────────────────────────────── */
  const sourceNode = useMemo(
    () =>
      dragState.sourceId
        ? { id: dragState.sourceId, ...store.map[dragState.sourceId] }
        : null,
    [dragState.sourceId, store.map],
  );
  const overlayIconSize = Math.round(fontSize * 1.15);

  /* callback ref: set initial ghost position on mount */
  const ghostCallbackRef = useCallback(
    (el) => {
      ghostRef.current = el;
      if (el && dragInternals.current.phase === "dragging") {
        const x = dragInternals.current.startX + 16;
        const y = dragInternals.current.startY - row_height / 2;
        el.style.transform = `translate(${x}px, ${y}px)`;
      }
    },
    [row_height],
  );

  /* ── render ────────────────────────────────────────── */
  return (
    <div
      ref={containerRef}
      onMouseLeave={() => {
        if (!dragState.isDragging) setHoveredId(null);
      }}
      style={{
        position: "relative",
        width: containerWidth,
        minHeight: 40,
        padding: "4px 0",
        fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
        overflow: "hidden",
        /* disable pointer events on tree during drag to prevent accidental clicks */
        pointerEvents: dragState.isDragging ? "none" : undefined,
        ...style,
      }}
    >
      {/* ── scope highlight indicator ──────────────────
          Goes away with row_hover: it is the same affordance family (a
          hover-driven wash), and keeping it while killing the per-row
          hover leaves the odd state of "the row doesn't light up but a
          box around it does". */}
      {scope_highlight && (
        <BackgroundIndicator
          top={indicator.top}
          height={indicator.height}
          left={indicator.left}
          visible={row_hover && indicator.visible}
          isDark={isDark}
        />
      )}

      {/* ── consumer-supplied highlight ────────────────
          Sits where BackgroundIndicator does — behind the rows, inside the
          same position:relative container the rows measure their offsets
          against, which is what a sliding indicator needs. */}
      {render_highlight
        ? render_highlight({ rowRefs: highlightRowRefs.current, visibleIds })
        : null}

      <ExplorerBranch
        childKeys={store.root}
        nodeMap={store.map}
        depth={0}
        isDark={isDark}
        colors={colors}
        fontSize={fontSize}
        expanded={expanded}
        onToggle={toggleExpand}
        draggable={draggable}
        isDragging={dragState.isDragging}
        sourceId={dragState.sourceId}
        registerRowRef={registerRowRef}
        onDragStart={handleRowDragStart}
        rowHeight={row_height}
        rowRadius={row_radius}
        rowHover={row_hover}
        onHoverRow={handleHoverRow}
        activeNodeId={active_node_id}
        contextMenuNodeId={context_menu_node_id}
        highlightColor={highlightColor}
        lockedExpandedIds={lockedExpandedIds}
        customHighlight={!!render_highlight}
      />

      {/* ── drop indicator ──────────────────────────── */}
      {dragState.isDragging && dragState.dropTarget && (
        <DropIndicator
          dropTarget={dragState.dropTarget}
          rowRefs={rowRefsMap}
          containerRef={containerRef}
          isDark={isDark}
          highlightColor={highlightColor}
        />
      )}

      {/* ── drag ghost (portal to body) ─────────────── */}
      {dragState.isDragging &&
        sourceNode &&
        ReactDOM.createPortal(
          <ShadowSurface
            ref={ghostCallbackRef}
            style={{
              position: "fixed",
              top: 0,
              left: 0,
              display: "flex",
              alignItems: "center",
              height: row_height,
              paddingLeft: 8,
              paddingRight: 12,
              gap: 4,
              fontSize,
              fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
              fontWeight: 400,
              color: colors.color,
              backgroundColor: colors.bg,
              borderRadius: 5,
              boxShadow: isDark
                ? "0 4px 16px rgba(0,0,0,0.5)"
                : "0 4px 16px rgba(0,0,0,0.12)",
              opacity: 0.92,
              whiteSpace: "nowrap",
              cursor: "grabbing",
              pointerEvents: "none",
              zIndex: Z.DRAG_GHOST,
              willChange: "transform",
            }}
          >
            {getNodeType(sourceNode) === "folder" && (
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  width: 18,
                  height: 18,
                  flexShrink: 0,
                  opacity: 0.7,
                }}
              >
                <Icon src="arrow_right" style={{ width: 14, height: 14 }} />
              </span>
            )}
            {sourceNode.prefix_icon && (
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexShrink: 0,
                }}
              >
                {typeof sourceNode.prefix_render === "function" ? (
                  sourceNode.prefix_render(overlayIconSize)
                ) : (
                  <Icon
                    src={sourceNode.prefix_icon}
                    style={{
                      width: overlayIconSize,
                      height: overlayIconSize,
                    }}
                  />
                )}
              </span>
            )}
            {sourceNode.chatKind === "character" && (
              <CharacterDragAvatar
                avatar={sourceNode.characterAvatar}
                name={sourceNode.characterName || sourceNode.label || "C"}
                isDark={isDark}
                size={20}
              />
            )}
            {sourceNode.prefix && (
              <span
                style={{
                  opacity: 0.5,
                  fontSize: fontSize - 1,
                  flexShrink: 0,
                }}
              >
                {sourceNode.prefix}
              </span>
            )}
            <span
              style={{
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {sourceNode.label}
            </span>
            {sourceNode.postfix && (
              <span
                style={{
                  opacity: 0.4,
                  fontSize: fontSize - 1,
                  flexShrink: 0,
                }}
              >
                {sourceNode.postfix}
              </span>
            )}
            {sourceNode.postfix_icon && (
              <span
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexShrink: 0,
                }}
              >
                <Icon
                  src={sourceNode.postfix_icon}
                  style={{
                    width: overlayIconSize,
                    height: overlayIconSize,
                  }}
                />
              </span>
            )}
          </ShadowSurface>,
          document.body,
        )}
    </div>
  );
};

export { Explorer as default, Explorer };
