import { useContext } from "react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import AppIcon, { CLAUDE_MARK, SQUIRCLE_EXPONENT } from "../../app-icon/app_icon";
import {
  BRAVE_MARK,
  DISCORD_MARK,
  GITHUB_MARK,
  MARKDOWN_MARK,
  NOTION_MARK,
  SQLITE_MARK,
  TELEGRAM_MARK,
  ZOTERO_MARK,
} from "../../app-icon/brand_marks";
import { LogoSVGs, UISVGs } from "../../../BUILTIN_COMPONENTs/icon/icon_manifest";
import { resolvePluginTrust } from "../../../SERVICEs/plugin_trust";

/* Every store item as a flat macOS app icon (#207, #484): the app icon's
   rounded square in one solid colour with the product's own mark, the
   AppIcon the New Chat and Rooms guides use. No gradient, highlight or
   shadow, and no line drawing: an item without a mark of its own gets a
   filled glyph or its initial on a system colour.

   Order of authority: a curated mark for the toolkit id, then the icon the
   item carries (a monochrome SVG becomes its colour as the tile with the
   mark in white; a many-coloured one sits on white), then its initial. */

/* Apple's system colours, for items that bring none. */
const SYSTEM_COLORS = ["#007aff", "#34c759", "#ff9500", "#af52de", "#ff2d55", "#5ac8fa", "#5856d6", "#ff3b30", "#30b0c7", "#a2845e"];

const hashString = (value) => {
  let h = 0;
  for (const ch of String(value || "")) h = (h * 31 + ch.codePointAt(0)) >>> 0;
  return h;
};
export const systemColorFor = (seed) => SYSTEM_COLORS[hashString(seed) % SYSTEM_COLORS.length];

export const luminanceOf = (hex) => luminance(hex);

const luminance = (hex) => {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(hex || "").trim());
  if (!m) return null;
  let v = m[1];
  if (v.length === 3) v = v.split("").map((c) => c + c).join("");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const pathMark = (d, fill = "#fff") => () => <path d={d} fill={fill} fillRule="evenodd" />;
const imageMark = (href, scale = 1) => () => {
  const s = 24 * scale;
  const o = (24 - s) / 2;
  return <image href={href} x={o} y={o} width={s} height={s} preserveAspectRatio="xMidYMid meet" />;
};
const initialMark = (letter) => () => (
  <text
    x="12"
    y="12"
    dy="0.36em"
    textAnchor="middle"
    fontSize="17"
    fontWeight="700"
    fill="#fff"
    style={{ fontFamily: "-apple-system, BlinkMacSystemFont, 'SF Pro Display', 'Inter', sans-serif" }}
  >
    {letter}
  </text>
);
const glyphMark = (Glyph, color) => () => (
  <g style={{ color }} fill={color}>
    <Glyph />
  </g>
);

/* Filled glyphs for the reference servers that have no logo. */
const FOLDER = "M2 6.6A2.6 2.6 0 0 1 4.6 4h4.2a2 2 0 0 1 1.42.59L11.8 6.2h7.6A2.6 2.6 0 0 1 22 8.8v8.6a2.6 2.6 0 0 1-2.6 2.6H4.6A2.6 2.6 0 0 1 2 17.4z";
const FETCH = "M12 2a10 10 0 1 1 0 20a10 10 0 0 1 0-20zM10.8 6h2.4v6.4h3.1L12 17.4l-4.3-5h3.1z";
const graphMark = () => (
  <>
    <rect x="5.2" y="11.4" width="13.6" height="2.2" rx="1.1" fill="#fff" transform="rotate(-60 12 12.5)" />
    <rect x="5.2" y="11.4" width="13.6" height="2.2" rx="1.1" fill="#fff" transform="rotate(60 12 12.5)" />
    <rect x="6" y="5.9" width="12" height="2.2" rx="1.1" fill="#fff" />
    <circle cx="6" cy="7" r="3.2" fill="#fff" />
    <circle cx="18" cy="7" r="3.2" fill="#fff" />
    <circle cx="12" cy="18" r="3.4" fill="#fff" />
  </>
);
const microsoftMark = () => (
  <>
    <rect x="2" y="2" width="9.5" height="9.5" fill="#F25022" />
    <rect x="12.5" y="2" width="9.5" height="9.5" fill="#7FBA00" />
    <rect x="2" y="12.5" width="9.5" height="9.5" fill="#00A4EF" />
    <rect x="12.5" y="12.5" width="9.5" height="9.5" fill="#FFB900" />
  </>
);

const slackGlyph = LogoSVGs?.slack;

/* Curated tiles by toolkit id: the product's colour and official mark. */
const CURATED = {
  "mcp.dev.github-remote": { fill: "#1f2328", mark: pathMark(GITHUB_MARK) },
  "mcp.productivity.notion-remote": { fill: "#ffffff", mark: pathMark(NOTION_MARK, "#000") },
  "mcp.productivity.slack-remote": slackGlyph ? { fill: "#4a154b", mark: glyphMark(slackGlyph, "#fff") } : null,
  "mcp.productivity.discord": { fill: "#5865f2", mark: pathMark(DISCORD_MARK) },
  "mcp.productivity.telegram": { fill: "#26a5e4", mark: pathMark(TELEGRAM_MARK), markScale: 0.6 },
  "mcp.productivity.brave-search": { fill: "#fb542b", mark: pathMark(BRAVE_MARK) },
  "mcp.workspace.sqlite": { fill: "#003b57", mark: pathMark(SQLITE_MARK) },
  "mcp.workspace.zotero-readonly": { fill: "#cc2936", mark: pathMark(ZOTERO_MARK), markScale: 0.5 },
  "mcp.workspace.markitdown": { fill: "#111113", mark: pathMark(MARKDOWN_MARK) },
  "mcp.dev.microsoft-learn": { fill: "#ffffff", mark: microsoftMark, markScale: 0.48 },
  "mcp.workspace.filesystem": { fill: "#1d7cf2", mark: pathMark(FOLDER), markScale: 0.58 },
  "mcp.memory.memory": { fill: "#8b5cf6", mark: graphMark, markScale: 0.56 },
  "mcp.workspace.fetch": { fill: "#0f9f8f", mark: pathMark(FETCH), markScale: 0.58 },
  /* Icons that bring their own plate: the tile takes the plate's colour. */
  "mcp.dev.figma-remote": { fill: "#000000", plate: true, scale: 1.0, markScale: 1 },
  "mcp.browser.browser-use-local": { fill: "#18181b", plate: true, scale: 1.0, markScale: 1 },
};

/* Skill packs by store id: Anthropic's own skills carry the Claude mark. */
const CURATED_PACKS = {
  "skillpack.frontend-design": { fill: "#d97757", mark: pathMark(CLAUDE_MARK) },
  "skillpack.doc-coauthoring": { fill: "#d97757", mark: pathMark(CLAUDE_MARK) },
};

const svgFills = (content) => {
  const fills = new Set();
  const re = /fill\s*=\s*["'](#[0-9a-fA-F]{3,8})["']/g;
  let m = re.exec(content);
  while (m) {
    fills.add(m[1].toLowerCase());
    m = re.exec(content);
  }
  return fills;
};

const fileHref = (icon) =>
  icon.mimeType === "image/svg+xml"
    ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(icon.content)}`
    : `data:${icon.mimeType};base64,${icon.content}`;

const isFileIcon = (icon) =>
  Boolean(icon && (icon.type === "file" || icon.type == null) && icon.content && icon.mimeType);

const fromFileIcon = (icon) => {
  const scale = 1;
  if (icon.mimeType === "image/svg+xml" && !/gradient/i.test(icon.content)) {
    const fills = svgFills(icon.content);
    if (fills.size === 1) {
      const [color] = fills;
      const lum = luminance(color);
      if (lum != null && lum < 0.85) {
        const white = icon.content.replace(new RegExp(color.replace("#", "#?"), "gi"), "#ffffff");
        return {
          fill: color,
          mark: imageMark(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(white)}`, scale),
        };
      }
    }
  }
  return { fill: "#ffffff", mark: imageMark(fileHref(icon), scale) };
};

const fromBuiltinIcon = (icon) => {
  const Glyph = (icon?.name && (LogoSVGs?.[icon.name] || UISVGs?.[icon.name])) || null;
  if (!Glyph) return null;
  const plate = icon.backgroundColor && luminance(icon.backgroundColor) != null ? icon.backgroundColor : null;
  if (plate) return { fill: plate, mark: glyphMark(Glyph, icon.color || "#fff") };
  const color = icon.color && luminance(icon.color) != null && luminance(icon.color) < 0.85 ? icon.color : null;
  return { fill: color || systemColorFor(icon.name), mark: glyphMark(Glyph, "#fff"), markScale: 0.52 };
};

/* ── Whole app artwork, full bleed (#207) ──
   An image that is itself an app icon fills the tile and is clipped to the
   squircle, never shown shrunk on a plate. PuPu's own apps always get this;
   any SVG that paints its own full-canvas plate does too. When that plate
   has rounder corners than the squircle, the art is scaled up just enough
   that its corners fall outside the clip. */

/* Is this store item one of PuPu's own apps? */
export const isFirstPartyStoreItem = (entry) => resolvePluginTrust(entry).origin === "official";

const SQUIRCLE_POINTS = (() => {
  const e = 2 / SQUIRCLE_EXPONENT;
  const points = [];
  for (let i = 0; i < 360; i += 1) {
    const t = (2 * Math.PI * i) / 360;
    points.push([
      0.5 * Math.abs(Math.cos(t)) ** e,
      0.5 * Math.abs(Math.sin(t)) ** e,
    ]);
  }
  return points;
})();

/* The smallest scale at which a square with corner radius `rho` (a
   fraction of its side) covers the unit squircle. */
export const coverScaleFor = (rho) => {
  const radius = Math.min(Math.max(Number(rho) || 0, 0), 0.5);
  for (let scale = 1; scale < 1.5; scale += 0.005) {
    const half = 0.5 * scale;
    const r = radius * scale;
    const inner = half - r;
    const covers = SQUIRCLE_POINTS.every(([x, y]) => {
      if (x > half || y > half) return false;
      if (x <= inner || y <= inner) return true;
      return (x - inner) ** 2 + (y - inner) ** 2 <= r * r + 1e-9;
    });
    if (covers) return Math.round(scale * 1000) / 1000;
  }
  return 1.5;
};

const numberAttr = (tag, name) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*["']([^"']+)["']`).exec(tag);
  return m ? m[1].trim() : null;
};

/* The plate an SVG paints under its art: its first element, a rect over
   the whole canvas. Returns its corner radius as a fraction of the side,
   or null when the SVG has no such plate. */
export const svgPlateOf = (content) => {
  const text = String(content || "");
  const root = /<svg\b[^>]*>/i.exec(text)?.[0];
  if (!root) return null;
  const box = numberAttr(root, "viewBox")?.split(/[\s,]+/).map(Number);
  const width = box?.length === 4 ? box[2] : Number(numberAttr(root, "width"));
  const height = box?.length === 4 ? box[3] : Number(numberAttr(root, "height"));
  const x0 = box?.length === 4 ? box[0] : 0;
  const y0 = box?.length === 4 ? box[1] : 0;
  if (!(width > 0) || width !== height) return null;
  const body = text.slice(text.indexOf(root) + root.length);
  const first = /<(?!\/|g\b|defs\b|title\b|desc\b|!--)([a-zA-Z]+)\b[^>]*>/.exec(body);
  if (!first || first[1].toLowerCase() !== "rect") return null;
  const tag = first[0];
  const size = (value, whole) =>
    value == null ? NaN : /%$/.test(value) ? (parseFloat(value) / 100) * whole : Number(value);
  const w = size(numberAttr(tag, "width"), width);
  const h = size(numberAttr(tag, "height"), height);
  const x = Number(numberAttr(tag, "x") || 0);
  const y = Number(numberAttr(tag, "y") || 0);
  const near = (a, b) => Math.abs(a - b) <= width * 0.01;
  if (!near(w, width) || !near(h, height) || !near(x, x0) || !near(y, y0)) return null;
  const rx = Number(numberAttr(tag, "rx") ?? numberAttr(tag, "ry") ?? 0) || 0;
  const fill = numberAttr(tag, "fill");
  return { rho: rx / width, fill: /^#[0-9a-f]{3,6}$/i.test(fill || "") ? fill : null };
};

const fullArt = (href, scale = 1) => () => {
  const s = 100 * scale;
  const o = (100 - s) / 2;
  return <image href={href} x={o} y={o} width={s} height={s} preserveAspectRatio="xMidYMid slice" />;
};

const fullBleedSpec = (icon, firstParty) => {
  if (icon.mimeType === "image/svg+xml") {
    const plate = svgPlateOf(icon.content);
    if (plate) {
      return { fill: plate.fill || "#ffffff", art: fullArt(fileHref(icon), coverScaleFor(plate.rho)) };
    }
    return null;
  }
  /* A raster app icon of our own: taken as square art and rounded here. */
  return firstParty ? { fill: "#ffffff", art: fullArt(fileHref(icon), 1) } : null;
};

const initialOf = (name) => {
  const ch = String(name || "").trim().match(/[\p{L}\p{N}]/u);
  return ch ? ch[0].toUpperCase() : "?";
};

/* Resolve any store item to an AppIcon spec. */
export const resolveStoreIconSpec = ({ toolkitId, packId, icon, name, accent, firstParty = false } = {}) => {
  if (packId && CURATED_PACKS[packId]) return CURATED_PACKS[packId];
  const curated = toolkitId ? CURATED[toolkitId] : null;
  if (curated && !curated.plate) return curated;
  if (curated?.plate && isFileIcon(icon)) {
    return { fill: curated.fill, mark: imageMark(fileHref(icon), curated.scale), markScale: curated.markScale };
  }
  if (isFileIcon(icon)) {
    const full = fullBleedSpec(icon, firstParty);
    if (full) return full;
    if (icon.mimeType === "image/png" || icon.mimeType === "image/jpeg") {
      return { fill: "#ffffff", mark: imageMark(fileHref(icon), 1.15), markScale: 0.7 };
    }
    return fromFileIcon(icon);
  }
  if (icon?.type === "emoji" && typeof icon.emoji === "string" && icon.emoji.trim()) {
    const emoji = icon.emoji.trim();
    return {
      fill: "#ffffff",
      markScale: 0.62,
      mark: () => (
        <text x="12" y="12" dy="0.35em" textAnchor="middle" fontSize="19">
          {emoji}
        </text>
      ),
    };
  }
  /* A skill pack's (or a command plate's) builtin glyph says nothing about
     the product: its initial on its own colour reads better. */
  if (icon?.type === "builtin" && icon.name !== "command" && icon.name !== "tool") {
    const spec = fromBuiltinIcon(icon);
    if (spec) return spec;
  }
  const accentLum = luminance(accent);
  const fill = accentLum != null && accentLum < 0.85 ? accent : systemColorFor(toolkitId || packId || name);
  return { fill, mark: initialMark(initialOf(name)), markScale: 0.7 };
};

export default function StoreAppIcon({ size = 56, cutout = false, style, ...item }) {
  const { onThemeMode } = useContext(ConfigContext) || {};
  const spec = resolveStoreIconSpec(item);
  return (
    <AppIcon
      app={spec}
      size={size}
      isDark={onThemeMode === "dark_mode"}
      markScale={spec.markScale || 0.56}
      cutout={cutout}
      style={{ flexShrink: 0, ...style }}
    />
  );
}
