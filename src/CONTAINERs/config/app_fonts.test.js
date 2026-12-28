import {
  APP_FONT_OPTIONS,
  DEFAULT_APP_FONT,
  appFontOptionsFor,
  effectiveAppFont,
  normalizeAppFont,
  resolveAppFont,
} from "./app_fonts";

describe("app fonts (#484)", () => {
  test("the default is the OS stack, SF Pro first and the locale's CJK face before the others", () => {
    expect(DEFAULT_APP_FONT).toBe("system");
    const zh = resolveAppFont(undefined, "zh-CN");
    expect(zh.body.startsWith("-apple-system")).toBe(true);
    expect(zh.body.indexOf('"PingFang SC"')).toBeLessThan(zh.body.indexOf('"PingFang TC"'));
    const tw = resolveAppFont("system", "zh-TW");
    expect(tw.body.indexOf('"PingFang TC"')).toBeLessThan(tw.body.indexOf('"PingFang SC"'));
    expect(resolveAppFont("system", "en").title).toContain('"SF Pro Display"');
  });

  test("a stack is never wrapped in quotes as a whole", () => {
    for (const option of APP_FONT_OPTIONS) {
      const set = resolveAppFont(option.value, "en");
      expect(set.body.endsWith("sans-serif")).toBe(true);
    }
    for (const option of appFontOptionsFor("zh-CN")) {
      const set = resolveAppFont(option.value, "zh-CN");
      for (const stack of Object.values(set)) {
        expect(stack.startsWith('"-apple-system')).toBe(false);
        expect(stack.endsWith("sans-serif")).toBe(true);
      }
    }
  });

  test("classic restores the earlier per-language pairing", () => {
    expect(resolveAppFont("classic", "en").body.startsWith('"Jost",')).toBe(true);
    expect(resolveAppFont("classic", "en").title.startsWith('"NunitoSans",')).toBe(true);
    expect(resolveAppFont("classic", "zh-CN").body.startsWith('"LXGWWenKai",')).toBe(true);
    expect(resolveAppFont("classic", "ja").body.startsWith('"KleeOne",')).toBe(true);
    expect(resolveAppFont("classic", "ru").body.startsWith('"Onest",')).toBe(true);
  });

  test("a named font applies to every role and falls back to the OS stack", () => {
    const jost = resolveAppFont("jost", "en");
    expect(jost.body).toBe(jost.title);
    expect(jost.body.startsWith('"Jost", -apple-system')).toBe(true);
    const wenkai = resolveAppFont("lxgw_wenkai", "zh-CN");
    expect(wenkai.body.startsWith('"LXGWWenKai", -apple-system')).toBe(true);
    expect(wenkai.body).toContain('"PingFang SC"');
  });

  test("each language lists only the system font and the faces picked for it", () => {
    const values = (locale) => appFontOptionsFor(locale).map((option) => option.value);
    expect(values("en")).toEqual(["system", "classic", "jost", "nunito_sans"]);
    expect(values("fr")).toEqual(values("en"));
    expect(values("zh-CN")).toEqual(["system", "lxgw_wenkai"]);
    expect(values("zh-TW")).toEqual(["system", "lxgw_wenkai_tc"]);
    expect(values("ja")).toEqual(["system", "klee_one"]);
    expect(values("ko")).toEqual(["system", "lxgw_wenkai_kr"]);
    expect(values("ru")).toEqual(["system", "onest"]);
    expect(values("xx")).toEqual(values("en"));
  });

  test("a face picked for another language falls back to system there, and comes back with its language", () => {
    expect(effectiveAppFont("jost", "zh-CN")).toBe("system");
    expect(resolveAppFont("jost", "zh-CN").body.startsWith("-apple-system")).toBe(true);
    expect(effectiveAppFont("lxgw_wenkai", "en")).toBe("system");
    expect(effectiveAppFont("lxgw_wenkai", "zh-CN")).toBe("lxgw_wenkai");
    expect(effectiveAppFont("classic", "zh-CN")).toBe("lxgw_wenkai");
    expect(effectiveAppFont("classic", "en")).toBe("classic");
  });

  test("an unknown or missing value falls back to system", () => {
    expect(normalizeAppFont("comic_sans")).toBe("system");
    expect(normalizeAppFont(undefined)).toBe("system");
    expect(normalizeAppFont("lxgw_wenkai")).toBe("lxgw_wenkai");
  });
});
