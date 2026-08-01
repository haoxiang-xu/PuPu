import { useContext } from "react";
import { ConfigContext } from "../../../CONTAINERs/config/context";
import { themeHighlightColor } from "../../../CONTAINERs/config/theme_highlight";
import { providerSecretConfiguredForField } from "../../../SERVICEs/provider_secret_status";
import Button from "../../../BUILTIN_COMPONENTs/input/button";
import Icon from "../../../BUILTIN_COMPONENTs/icon/icon";

const PROVIDER_LABEL = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  ollama: "Ollama",
};

const PROVIDER_ICON = {
  openai: "open_ai",
  anthropic: "Anthropic",
  ollama: "ollama",
};

const CompletionStep = ({ selectedProviders, onFinish }) => {
  const { onThemeMode, theme } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";
  const highlight = themeHighlightColor(theme);

  const headingColor = isDark ? "rgba(var(--pupu-text-rgb),0.92)" : "rgba(var(--pupu-text-rgb),0.88)";
  const subColor = isDark ? "rgba(var(--pupu-text-rgb),0.40)" : "rgba(var(--pupu-text-rgb),0.38)";
  const cardBg = "transparent";
  const cardBorder = "rgba(var(--pupu-text-rgb),0.08)";


  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
      }}
    >
      {/* Success icon */}
      <Icon
        src="check"
        color={highlight}
        style={{
          width: 32,
          height: 32,
          marginBottom: 16,
        }}
      />

      <div
        style={{
          fontSize: 18,
          fontWeight: 700,
          fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
          color: headingColor,
          marginBottom: 6,
          letterSpacing: "-0.3px",
        }}
      >
        You're all set!
      </div>
      <div
        style={{
          fontSize: 14,
          fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
          color: subColor,
          marginBottom: 24,
          lineHeight: 1.5,
        }}
      >
        PuPu is ready. Here's what was configured.
      </div>

      {/* Provider summary cards */}
      {selectedProviders.length > 0 && (
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: 6,
            marginBottom: 24,
          }}
        >
          {selectedProviders.map((pk) => {
            // Existence signal, never the value — the legacy plaintext is gone
            // once the encrypted SQL credential is authoritative (N+1).
            const hasKey =
              pk === "ollama" ||
              providerSecretConfiguredForField(`${pk}_api_key`);
            return (
              <div
                key={pk}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 10,
                  padding: "8px 12px",
                  borderRadius: 8,
                  background: cardBg,
                  border: `1px solid ${cardBorder}`,
                }}
              >
                <Icon
                  src={PROVIDER_ICON[pk] || "bot"}
                  style={{ width: 18, height: 18, flexShrink: 0 }}
                />
                <span
                  style={{
                    fontSize: 13,
                    fontWeight: 600,
                    fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
                    color: headingColor,
                    flex: 1,
                  }}
                >
                  {PROVIDER_LABEL[pk] || pk}
                </span>
                <Icon
                  src={hasKey ? "check" : "circle"}
                  color={subColor}
                  style={{ width: 14, height: 14, flexShrink: 0 }}
                />
                <span
                  style={{
                    fontSize: 12,
                    fontFamily: theme?.font?.fontFamily || "Jost, sans-serif",
                    color: subColor,
                  }}
                >
                  {hasKey
                    ? pk === "ollama"
                      ? "Ready"
                      : "API key saved"
                    : "No key"}
                </span>
              </div>
            );
          })}
        </div>
      )}

      {/* CTA */}
      <Button
        label="Start using PuPu"
        postfix_icon="arrow_right"
        onClick={onFinish}
        style={{
          root: {
            fontSize: 13,
            alignSelf: "flex-end",
          },
        }}
      />
    </div>
  );
};

export default CompletionStep;
