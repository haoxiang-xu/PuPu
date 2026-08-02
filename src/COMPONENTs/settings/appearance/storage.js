import {
  SEMANTIC_DEFAULTS,
  SEMANTIC_PRESETS,
  SEMANTIC_FAMILIES,
} from "../../../BUILTIN_COMPONENTs/theme/semantic_tokens";
import { resolveSemanticPalette } from "../../../CONTAINERs/config/theme_semantic";
import {
  readNamespace,
  updateNamespace,
} from "../../../SERVICEs/settings_repository";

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

const familyOf = (tier) =>
  Object.entries(SEMANTIC_FAMILIES).find(([, f]) => f.children.includes(tier));

/* Normalize away a tier value that merely restates the preset. Only valid
   while the tier's family root is NOT customized: in that case auto produces
   the preset value anyway, so storing it is noise. Once the root IS
   customized, auto produces a DERIVED value instead, and a tier still equal
   to the preset is a deliberate pin — stripping it there would silently
   switch the user over to derivation, which is exactly what the pin
   migration below exists to prevent. */
const stripAutoTiers = (theme) => {
  for (const mode of ["light_mode", "dark_mode"]) {
    const bag = theme.custom[mode];
    for (const tier of DERIVED_TIERS) {
      const family = familyOf(tier);
      if (family && bag[family[0]] != null) continue;
      if (bag[tier] && bag[tier] === presetTierDefault(theme.preset, mode, tier)) {
        delete bag[tier];
      }
    }
  }
  return theme;
};

/* Tiers that started auto-deriving after themes were already in the wild.
   Each entry is a one-time migration, not a standing rule — a tier that has
   always derived (sidebar, surface) must never appear here, or existing users
   would get their currently-derived values frozen as explicit overrides. */
const LEGACY_PIN_TIERS = [{ root: "text", tier: "textMuted" }];
const PIN_MIGRATION_KEY = "themeTierPins";

/* Deliberately a sibling of `theme` in the appearance namespace, not a field
   inside it: `theme` is what the editor exports as pupu-theme.json, and its
   shape is a published contract. A migration marker is local bookkeeping and
   has no business travelling in someone's exported theme file. */
const pinMigrationDone = () => {
  const appearance = readAppearance();
  return appearance[PIN_MIGRATION_KEY] === true;
};

const applyLegacyPins = (theme) => {
  const pinned = [];
  for (const mode of ["light_mode", "dark_mode"]) {
    const bag = theme.custom[mode];
    for (const { root, tier } of LEGACY_PIN_TIERS) {
      if (bag[root] == null || bag[tier] != null) continue;
      const shipped = presetTierDefault(theme.preset, mode, tier);
      /* Only pin when derivation would actually move the color. If auto lands
         on the same value the user already sees, a pin buys nothing and just
         turns an auto tier into a manual one. */
      const derived = resolveSemanticPalette(mode, {
        preset: theme.preset,
        custom: theme.custom,
      })[tier];
      if (shipped && derived !== shipped) {
        bag[tier] = shipped;
        pinned.push(`${mode}.${tier}`);
      }
    }
  }
  return pinned;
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
  }
  /* Runs at most once per install, on the first read after the tier started
     deriving. Marked as done even when it pins nothing, so that a user who
     customizes the root LATER gets derivation — by then it is a choice they
     are making, not a change happening to them.

     Must stay BELOW the details block: the namespace write replaces
     `theme` wholesale, so persisting a half-built result would drop every key
     attached after it — details among them. */
  if (!pinMigrationDone()) {
    const pinned = applyLegacyPins(result);
    persistWithPinMarker(pinned.length ? result : null);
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

/* One write for both the marker and (when there is one) the pinned theme, so
   a crash between them cannot leave the marker set on an unpinned theme.

   No throwSyncWriteErrors here, unlike the ordinary persist path: this write
   is a side effect of a READ, and readThemeSettings runs inside React render
   (the config container, the editor's initial state). A full disk must not
   take the app down on boot. Losing the write is survivable — the marker
   stays unset and the migration simply runs again next launch, pinning the
   same values. */
const persistWithPinMarker = (themeOrNull) => {
  try {
    updateNamespace(APPEARANCE_NAMESPACE, (current) => {
      const appearance = isObject(current) ? current : {};
      return {
        ...appearance,
        [PIN_MIGRATION_KEY]: true,
        ...(themeOrNull ? { theme: themeOrNull } : {}),
      };
    }).catch(() => {});
  } catch (_e) {
    // See above: a migration that could not persist retries on next boot.
  }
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

export const clearThemeCustomColor = (mode, key) => {
  const theme = readThemeSettings();
  const bag = { ...theme.custom[mode] };
  delete bag[key];
  theme.custom[mode] = bag;
  persist(theme);
  return theme;
};
