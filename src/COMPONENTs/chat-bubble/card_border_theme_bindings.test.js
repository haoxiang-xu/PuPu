/**
 * Source-scan lock: every in-bubble "card" surface (code-diff card, the
 * trace-chain tool-call info block, and each artifact card) binds the
 * cardBorder JSON-details channel — constant 1px transparent border by
 * default, themeable via --pupu-card-border (high_contrast opts in).
 *
 * See src/CONTAINERs/config/theme_semantic.js (DETAIL_DEFAULTS.cardBorder)
 * and src/BUILTIN_COMPONENTs/theme/semantic_tokens.js (high_contrast details).
 */
import React from "react";
import { render, screen } from "@testing-library/react";
import Timeline from "../../BUILTIN_COMPONENTs/timeline/timeline";
import { ConfigContext } from "../../CONTAINERs/config/context";

const fs = require("fs");
const path = require("path");

jest.mock("../../BUILTIN_COMPONENTs/icon/icon", () => () => null);

const CARD_BORDER_VAR = 'var(--pupu-card-border, transparent)';

const read = (relPath) =>
  fs.readFileSync(path.join(__dirname, relPath), "utf8");

describe("cardBorder details channel bindings", () => {
  test("code-diff card outer container binds --pupu-card-border", () => {
    const src = read("interact/code_diff_interact.js");
    expect(src).toContain(CARD_BORDER_VAR);
  });

  test("trace-chain tool-call info/detail block (Timeline details container) binds --pupu-card-border", () => {
    const src = read("../../BUILTIN_COMPONENTs/timeline/timeline.js");
    expect(src).toContain(CARD_BORDER_VAR);
  });

  test.each([
    [true, "6px", "8px"],
    [false, "8px", "10px"],
  ])("Timeline shares its actual inset with internal dividers (compact=%s)", (compact, block, inset) => {
    render(
      <ConfigContext.Provider value={{ theme: {} }}>
        <Timeline
          compact={compact}
          expanded_indices={[0]}
          items={[{ title: "Audit", details: "Audit details" }]}
        />
      </ConfigContext.Provider>,
    );
    const { style } = screen.getByText("Audit details");
    expect(style.padding).toBe(`${block} ${inset}`);
    expect(style.getPropertyValue("--pupu-timeline-details-inset")).toBe(inset);
  });

  test("code block container binds the card border", () => {
    const src = read("../../BUILTIN_COMPONENTs/code/code.js");
    expect(src).toContain(CARD_BORDER_VAR);
  });

  test("files_changed_card outer container binds --pupu-card-border", () => {
    const src = read("artifact-summary/files_changed_card.js");
    expect(src).toContain(CARD_BORDER_VAR);
  });

  test("generic_artifact_card outer container binds --pupu-card-border", () => {
    const src = read("artifact-summary/generic_artifact_card.js");
    expect(src).toContain(CARD_BORDER_VAR);
  });

  test("plan_card outer container binds --pupu-card-border", () => {
    const src = read("artifact-summary/plan_card.js");
    expect(src).toContain(CARD_BORDER_VAR);
  });

  test.each([
    "memory_v2_journal_reload.js",
    "memory_v2_pending_reviews.js",
    "memory_v2_trace_audit.js",
  ])("%s extends only the internal divider across the card padding", (file) => {
    const src = read(file);
    expect(src).toMatch(/borderTop:[^,]*1px solid var\(--pupu-border-strong,/);
    expect(src).toContain('marginInline: "calc(0px - var(--pupu-timeline-details-inset, 0px))"');
    expect(src).toContain('paddingInline: "var(--pupu-timeline-details-inset, 0px)"');
  });
});
