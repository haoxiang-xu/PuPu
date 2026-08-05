import {
  SEMANTIC_DEFAULTS,
  SEMANTIC_PRESETS,
  SEMANTIC_FAMILIES,
} from "../../../BUILTIN_COMPONENTs/theme/semantic_tokens";
import {
  readNamespace,
  updateNamespace,
} from "../../../SERVICEs/settings_repository";
import {
  DETAIL_DEFAULTS,
  DETAIL_LITERAL_KEYS,
  resolveThemeDetails,
} from "../../../CONTAINERs/config/theme_semantic";

const APPEARANCE_NAMESPACE = "appearance";

const DERIVED_TIERS = Object.values(SEMANTIC_FAMILIES).flatMap(
  (f) => f.children,
);

const isObject = (v) => v != null && typeof v === "object" && !Array.isArray(v);

const presetTierDefault = (preset, mode, tier) => {
  const p = (SEMANTIC_PRESETS[preset] && SEMANTIC_PRESETS[preset][mode]) || {};
  const d = SEMANTIC_DEFAULTS[mode] || {};
  return p[tier] || d[tier];
};

/* Normalise "pinned to exactly the value it would have anyway" back to
   linked, so storage stays minimal and the exported JSON never carries
   redundant keys.

   Known edge, accepted and documented so nobody files it as a bug: a user
   who deliberately pins a child to a value that happens to equal the
   default gets silently re-linked. That behaviour already existed for
   sidebar/surface; the alternative is storing redundant keys forever. */
const stripAutoTiers = (theme) => {
  for (const mode of ["light_mode", "dark_mode"]) {
    const bag = theme.custom[mode];
    for (const tier of DERIVED_TIERS) {
      if (bag[tier] && bag[tier] === presetTierDefault(theme.preset, mode, tier)) {
        delete bag[tier];
      }
    }
  }
  return theme;
};

/* Same normalisation for the alpha channel. The three published literal
   keys (chipBorder/menuBorder/cardBorder) are NOT strength steps and must
   never be stripped — they are per-sink literals whose whole point is to
   be carried verbatim. */
const stripDefaultDetails = (theme) => {
  if (!isObject(theme.details)) return theme;
  for (const mode of ["light_mode", "dark_mode"]) {
    const bag = theme.details[mode];
    if (!isObject(bag)) continue;
    const withoutUser = resolveThemeDetails(mode, { preset: theme.preset });
    for (const key of Object.keys(bag)) {
      if (DETAIL_LITERAL_KEYS.includes(key)) continue;
      if (!(key in (DETAIL_DEFAULTS[mode] || {}))) continue;
      if (bag[key] === withoutUser[key]) delete bag[key];
    }
  }
  return theme;
};

const readAppearance = () => {
  const appearance = readNamespace(APPEARANCE_NAMESPACE, {});
  return isObject(appearance) ? appearance : {};
};

const defaultTheme = () => ({
  preset: "default",
  custom: { light_mode: {}, dark_mode: {} },
});

export const readThemeSettings = () => {
  const appearance = readAppearance();
  const theme = isObject(appearance.theme) ? appearance.theme : {};
  const custom = isObject(theme.custom) ? theme.custom : {};
  const result = stripAutoTiers({
    preset: typeof theme.preset === "string" ? theme.preset : "default",
    custom: {
      light_mode: isObject(custom.light_mode) ? { ...custom.light_mode } : {},
      dark_mode: isObject(custom.dark_mode) ? { ...custom.dark_mode } : {},
    },
  });
  if (isObject(theme.details)) {
    result.details = {
      light_mode: isObject(theme.details.light_mode)
        ? { ...theme.details.light_mode }
        : {},
      dark_mode: isObject(theme.details.dark_mode)
        ? { ...theme.details.dark_mode }
        : {},
    };
    stripDefaultDetails(result);
  }
  return result;
};

const persist = (theme) => {
  /* Merge into the namespace so sibling appearance keys (theme_mode, locale)
     survive. Legacy parity: the pre-repository writeRoot called
     localStorage.setItem bare, so a synchronous write failure (quota) must
     keep throwing to the caller — throwSyncWriteErrors restores that in
     fallback mode. Everything else (SQL-mode async persistence, missing
     localStorage) stays silent via the noop catch, mirroring the legacy
     early-return/fire-and-forget behavior. */
  updateNamespace(
    APPEARANCE_NAMESPACE,
    (current) => {
      const appearance = isObject(current) ? current : {};
      return { ...appearance, theme };
    },
    { throwSyncWriteErrors: true },
  ).catch(() => {});
};

export const writeThemePreset = (preset) => {
  const theme = readThemeSettings();
  theme.preset = preset;
  persist(theme);
  return theme;
};

export const writeThemeCustomColor = (mode, key, value) => {
  const theme = readThemeSettings();
  theme.custom[mode] = { ...theme.custom[mode], [key]: value };
  persist(theme);
  return theme;
};

export const writeThemeCustom = (custom) => {
  const theme = readThemeSettings();
  theme.custom = {
    light_mode: isObject(custom?.light_mode) ? custom.light_mode : {},
    dark_mode: isObject(custom?.dark_mode) ? custom.dark_mode : {},
  };
  persist(theme);
  return theme;
};

export const writeThemeDetails = (details) => {
  const theme = readThemeSettings();
  theme.details = {
    light_mode: isObject(details?.light_mode) ? details.light_mode : {},
    dark_mode: isObject(details?.dark_mode) ? details.dark_mode : {},
  };
  persist(theme);
  return theme;
};

export const resetThemeSettings = () => {
  const theme = defaultTheme();
  persist(theme);
  return theme;
};

/* Pin one strength step's alpha. Presence of the key IS the pinned state —
   the same "missing key means linked" law the hex tiers already follow, so
   no new storage shape and the exported JSON stays byte-legal. */
export const writeThemeDetailValue = (mode, key, value) => {
  const theme = readThemeSettings();
  const details = isObject(theme.details)
    ? theme.details
    : { light_mode: {}, dark_mode: {} };
  theme.details = {
    light_mode: { ...(details.light_mode || {}) },
    dark_mode: { ...(details.dark_mode || {}) },
  };
  theme.details[mode] = { ...theme.details[mode], [key]: value };
  persist(theme);
  return theme;
};

export const clearThemeDetailValue = (mode, key) => {
  const theme = readThemeSettings();
  if (!isObject(theme.details)) return theme;
  const bag = { ...(theme.details[mode] || {}) };
  delete bag[key];
  theme.details = { ...theme.details, [mode]: bag };
  persist(theme);
  return theme;
};

export const clearThemeCustomColor = (mode, key) => {
  const theme = readThemeSettings();
  const bag = { ...theme.custom[mode] };
  delete bag[key];
  theme.custom[mode] = bag;
  persist(theme);
  return theme;
};

/* Editor-local view preference. Deliberately NOT inside `theme`: that
   object's shape is the published import/export contract, and a UI toggle
   has no business travelling inside someone's exported palette. */
export const readShowAllTiers = () => {
  const appearance = readAppearance();
  return appearance.theme_editor_show_tiers === true;
};

export const writeShowAllTiers = (value) => {
  updateNamespace(
    APPEARANCE_NAMESPACE,
    (current) => ({
      ...(isObject(current) ? current : {}),
      theme_editor_show_tiers: !!value,
    }),
    { throwSyncWriteErrors: true },
  ).catch(() => {});
  return !!value;
};
