import en from "../../../locales/en.json";
import zhCN from "../../../locales/zh-CN.json";
import {
  SKILL_REPO_ERROR_CODES,
  skillPackErrorKey,
} from "./skill_pack_store_install";

/* Every one of the eight frozen r1.2 error codes must have a real, non-empty
   string in both en and zh-CN (not just a key that falls back to the key
   name). The renderer maps codes -> strings through skillPackErrorKey. */
const leaf = (obj, dottedKey) => {
  const rel = dottedKey.replace(/^toolkit\./, "");
  return obj?.toolkit?.[rel];
};

describe("skill-pack error i18n coverage", () => {
  it.each(SKILL_REPO_ERROR_CODES)("code '%s' resolves in en + zh-CN", (code) => {
    const key = skillPackErrorKey(code);
    const enStr = leaf(en, key);
    const zhStr = leaf(zhCN, key);
    expect(typeof enStr).toBe("string");
    expect(enStr.trim().length).toBeGreaterThan(0);
    expect(typeof zhStr).toBe("string");
    expect(zhStr.trim().length).toBeGreaterThan(0);
  });

  it("the generic fallback string exists in en + zh-CN", () => {
    expect(typeof en.toolkit.skillpack_error_generic).toBe("string");
    expect(typeof zhCN.toolkit.skillpack_error_generic).toBe("string");
  });

  it("integrity copy conveys 'content does not match the reviewed version'", () => {
    expect(en.toolkit.skillpack_error_integrity.toLowerCase()).toContain("reviewed");
    expect(zhCN.toolkit.skillpack_error_integrity).toContain("审读");
  });
});
