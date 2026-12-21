import {
  APP_FONT_OPTIONS,
  DEFAULT_APP_FONT,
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
    const jost = resolveAppFont("jost", "zh-CN");
    expect(jost.body).toBe(jost.title);
    expect(jost.body.startsWith('"Jost", -apple-system')).toBe(true);
    expect(jost.body).toContain('"PingFang SC"');
  });

  test("an unknown or missing value falls back to system", () => {
    expect(normalizeAppFont("comic_sans")).toBe("system");
    expect(normalizeAppFont(undefined)).toBe("system");
    expect(normalizeAppFont("lxgw_wenkai")).toBe("lxgw_wenkai");
  });
});
