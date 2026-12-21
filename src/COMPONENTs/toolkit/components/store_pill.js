import Button from "../../../BUILTIN_COMPONENTs/input/button";

/* The App Store's capsule (#207, #484): Get, Open or a setup step, in the
   system blue on a quiet grey fill; `filled` is the detail page's primary
   blue capsule. A capsule is a shape, not a corner tier: its radius is
   half its height. */
export const storeBlue = (isDark) => (isDark ? "#0a84ff" : "#007aff");
export const storeFill = (isDark) => (isDark ? "rgba(120,120,128,0.24)" : "rgba(120,120,128,0.12)");

export default function StorePill({ label, isDark, filled = false, large = false, disabled = false, onClick, testId }) {
  const height = large ? 30 : 26;
  return (
    <Button
      label={label}
      disabled={disabled}
      onClick={(event) => {
        event?.stopPropagation?.();
        onClick?.(event);
      }}
      dom_props={testId ? { "data-testid": testId } : undefined}
      style={{
        fontSize: large ? 14 : 13,
        fontWeight: 700,
        minWidth: large ? 76 : 64,
        height,
        boxSizing: "border-box",
        justifyContent: "center",
        paddingVertical: 0,
        paddingHorizontal: 14,
        borderRadius: height / 2,
        color: filled ? "#fff" : storeBlue(isDark),
        root: { background: filled ? storeBlue(isDark) : storeFill(isDark) },
        hoverBackgroundColor: filled ? storeBlue(isDark) : undefined,
        state: { disabled: { root: { opacity: 0.5, cursor: "not-allowed" }, background: {} } },
      }}
    />
  );
}
