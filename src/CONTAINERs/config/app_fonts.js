/* App font choice (#484, Apple style).

   The default follows the OS: SF Pro and PingFang on a Mac, Segoe UI and
   Microsoft YaHei on Windows. The fonts PuPu used to ship as its look (Jost,
   and each language's own face such as LXGW WenKai) stay available as
   choices in Settings > Appearance > Font, each only for the language it
   was picked for.

   Every value here is a complete CSS font-family stack, so it can be written
   to a CSS variable or an inline style as is. Never wrap it in quotes. */

const CJK_SC = '"PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "Microsoft YaHei"';
const CJK_TC = '"PingFang TC", "Noto Sans TC", "Microsoft JhengHei"';
const CJK_JA = '"Hiragino Sans", "Hiragino Kaku Gothic ProN", "Noto Sans JP", "Yu Gothic UI"';
const CJK_KO = '"Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic"';

const LATIN_TEXT =
  '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI Variable Text", "Segoe UI", Inter, "Helvetica Neue", Arial';
const LATIN_DISPLAY =
  '-apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI Variable Display", "Segoe UI", Inter, "Helvetica Neue", Arial';

const CJK_BY_LOCALE = {
  "zh-CN": [CJK_SC, CJK_TC, CJK_JA, CJK_KO],
  "zh-TW": [CJK_TC, CJK_SC, CJK_JA, CJK_KO],
  ja: [CJK_JA, CJK_SC, CJK_TC, CJK_KO],
  ko: [CJK_KO, CJK_SC, CJK_TC, CJK_JA],
};
const DEFAULT_CJK = [CJK_SC, CJK_TC, CJK_JA, CJK_KO];

/* The OS stack for a locale: Latin first, then the locale's own CJK face so
   Han characters pick the right regional forms. */
export const systemFontStack = (locale, { display = false } = {}) =>
  [
    display ? LATIN_DISPLAY : LATIN_TEXT,
    ...(CJK_BY_LOCALE[locale] || DEFAULT_CJK),
    "sans-serif",
  ].join(", ");

/* The pre-#484 per-language pairing. Each language had its own faces
   picked for it, so each language offers only those (#484). */
const CLASSIC_FONT = {
  en: { body: "Jost", title: "NunitoSans", paragraph: "NunitoSans" },
  "zh-CN": { body: "LXGWWenKai", title: "LXGWWenKai", paragraph: "LXGWWenKai" },
  "zh-TW": { body: "LXGWWenKaiTC", title: "LXGWWenKaiTC", paragraph: "LXGWWenKaiTC" },
  ja: { body: "KleeOne", title: "KleeOne", paragraph: "KleeOne" },
  ko: { body: "LXGWWenKaiKR", title: "LXGWWenKaiKR", paragraph: "LXGWWenKaiKR" },
  es: { body: "Jost", title: "NunitoSans", paragraph: "NunitoSans" },
  fr: { body: "Jost", title: "NunitoSans", paragraph: "NunitoSans" },
  de: { body: "Jost", title: "NunitoSans", paragraph: "NunitoSans" },
  it: { body: "Jost", title: "NunitoSans", paragraph: "NunitoSans" },
  "pt-BR": { body: "Jost", title: "NunitoSans", paragraph: "NunitoSans" },
  ru: { body: "Onest", title: "Onest", paragraph: "Onest" },
};

export const DEFAULT_APP_FONT = "system";

/* Every choice PuPu knows. `family`: one bundled face (see src/index.css
   @font-face) used for every role; anything it can't draw falls through to
   the OS stack. "classic" is the language's own pairing, which for the
   Latin languages means two faces: Jost for the body, Nunito Sans for
   titles. */
export const APP_FONT_OPTIONS = [
  { value: "system", labelKey: "appearance.font_system" },
  { value: "classic", label: "Jost + Nunito Sans" },
  { value: "jost", label: "Jost", family: "Jost" },
  { value: "nunito_sans", label: "Nunito Sans", family: "NunitoSans" },
  { value: "onest", label: "Onest", family: "Onest" },
  { value: "lxgw_wenkai", label: "霞鹜文楷", family: "LXGWWenKai" },
  { value: "lxgw_wenkai_tc", label: "霞鶩文楷 TC", family: "LXGWWenKaiTC" },
  { value: "lxgw_wenkai_kr", label: "LXGW WenKai KR", family: "LXGWWenKaiKR" },
  { value: "klee_one", label: "Klee One", family: "KleeOne" },
];

const OPTION_BY_VALUE = Object.fromEntries(
  APP_FONT_OPTIONS.map((option) => [option.value, option]),
);

const LATIN_CHOICES = ["system", "classic", "jost", "nunito_sans"];
const FONT_CHOICES_BY_LOCALE = {
  en: LATIN_CHOICES,
  es: LATIN_CHOICES,
  fr: LATIN_CHOICES,
  de: LATIN_CHOICES,
  it: LATIN_CHOICES,
  "pt-BR": LATIN_CHOICES,
  "zh-CN": ["system", "lxgw_wenkai"],
  "zh-TW": ["system", "lxgw_wenkai_tc"],
  ja: ["system", "klee_one"],
  ko: ["system", "lxgw_wenkai_kr"],
  ru: ["system", "onest"],
};

/* A language whose own pairing is one face lists that face by name, and a
   stored "classic" means it. */
const SINGLE_FACE_CLASSIC = {
  "zh-CN": "lxgw_wenkai",
  "zh-TW": "lxgw_wenkai_tc",
  ja: "klee_one",
  ko: "lxgw_wenkai_kr",
  ru: "onest",
};

const choicesFor = (locale) =>
  FONT_CHOICES_BY_LOCALE[locale] || FONT_CHOICES_BY_LOCALE.en;

/* The choices Settings > Appearance > Font lists for a language. */
export const appFontOptionsFor = (locale) =>
  choicesFor(locale).map((value) => OPTION_BY_VALUE[value]);

export const normalizeAppFont = (value) =>
  OPTION_BY_VALUE[value] ? value : DEFAULT_APP_FONT;

/* The choice in effect for a language. The stored choice is kept as is, so
   switching the language away and back brings it back; a face picked for
   another language falls back to the system font here. */
export const effectiveAppFont = (choice, locale) => {
  const value = normalizeAppFont(choice);
  if (choicesFor(locale).includes(value)) return value;
  if (value === "classic" && SINGLE_FACE_CLASSIC[locale]) {
    return SINGLE_FACE_CLASSIC[locale];
  }
  return DEFAULT_APP_FONT;
};

const withFallback = (family, locale) =>
  `"${family}", ${systemFontStack(locale)}`;

/* -> { body, title, paragraph }, each a complete CSS font-family stack. */
export const resolveAppFont = (choice, locale) => {
  const value = effectiveAppFont(choice, locale);
  if (value === "classic") {
    const classic = CLASSIC_FONT[locale] || CLASSIC_FONT.en;
    return {
      body: withFallback(classic.body, locale),
      title: withFallback(classic.title, locale),
      paragraph: withFallback(classic.paragraph, locale),
    };
  }
  const family = OPTION_BY_VALUE[value]?.family;
  if (family) {
    const stack = withFallback(family, locale);
    return { body: stack, title: stack, paragraph: stack };
  }
  const text = systemFontStack(locale);
  return {
    body: text,
    title: systemFontStack(locale, { display: true }),
    paragraph: text,
  };
};
