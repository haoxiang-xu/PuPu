import ShadowSurface from "../../BUILTIN_COMPONENTs/material/shadow_surface";
import { memo, useContext, useEffect, useRef, useState, useCallback, useMemo } from "react";
import { ConfigContext } from "../../CONTAINERs/config/context";
import { FloatingTextField } from "../../BUILTIN_COMPONENTs/input/textfield";
import AttachPanel from "./components/attach_panel";
import TurnMutationQuarantine from "../chat-messages/components/turn_mutation_quarantine";
import CommandPalettePanel from "./components/command_palette_panel";
import InputActionButtons from "./components/input_action_buttons";
import EmojiPickerPanel, { EmojiPickerToggle } from "../emoji/emoji_picker";
import { renderFluentEmoji } from "../emoji/fluent_emoji";
import { useChatInputModels } from "./hooks/use_chat_input_models";
import { useFileDropOverlay } from "./hooks/use_file_drop_overlay";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import {
  extractCommands,
  findCommandTokens,
  listCommands,
} from "../../SERVICEs/command_registry";
import { getSkillFolderState } from "../../SERVICEs/skill_folder_storage";
import { isFolderNodeId } from "./components/command_tree";
import SkillOrganizerModal from "../command-organizer/skill_organizer_modal";
import { captureSendOrigin } from "../chat-messages/send_morph/send_morph_origin";

/**
 * Detect an in-progress slash token at the caret: a "/" at the input start or
 * after whitespace, with no whitespace between it and the caret. Returns
 * { start, query } (query includes the leading "/") or null. This is what
 * opens the command menu — anywhere in the text, not just at the start.
 */
/**
 * Detect an in-progress "@" mention at the caret: an "@" at the start or after
 * whitespace, then up to 40 characters with no newline or second "@". Spaces
 * are allowed, since a member's name can have them; the menu closes by itself
 * once nothing matches. Returns { start, query } (query includes the "@").
 */
export const detectMentionTrigger = (text, caret) => {
  if (typeof text !== "string") return null;
  const at = Number.isFinite(caret) ? caret : text.length;
  const before = text.slice(0, at);
  const idx = before.lastIndexOf("@");
  if (idx === -1) return null;
  if (idx > 0 && !/\s/.test(before[idx - 1])) return null;
  const between = before.slice(idx + 1);
  if (/[\n@]/.test(between) || between.length > 40) return null;
  return { start: idx, query: before.slice(idx) };
};

export const detectSlashTrigger = (text, caret) => {
  if (typeof text !== "string") return null;
  const at = Number.isFinite(caret) ? caret : text.length;
  const idx = text.lastIndexOf("/", at - 1);
  if (idx === -1) return null;
  if (idx > 0 && !/\s/.test(text[idx - 1])) return null;
  const between = text.slice(idx + 1, at);
  if (/\s/.test(between)) return null;
  return { start: idx, query: text.slice(idx, at) };
};

/* How long the emptied composer hides its placeholder once the draft has
   left (the morph clears the composer's text row in about this time), and a
   ceiling in case the send never clears the composer at all. */
const PLACEHOLDER_HUSH_MS = 200;
const PLACEHOLDER_HUSH_MAX_MS = 1500;

const ChatInput = ({
  value,
  onChange,
  onSend,
  onStop,
  isStreaming = false,
  sendDisabled = false,
  placeholder: placeholderProp,
  disclaimer,
  showAttachments = true,
  onAttachFile,
  onAttachLink,
  onAttachScreenshot,
  modelCatalog,
  selectedModelId,
  onSelectModel,
  reasoningEffortOptions = [],
  selectedReasoningEffort = null,
  defaultReasoningEffort = null,
  onSelectReasoningEffort,
  contextWindowPresets = [],
  selectedContextWindow = null,
  defaultContextWindow = null,
  maxContextWindow = null,
  onSelectContextWindow,
  modelSelectDisabled = false,
  showModelSelector = true,
  attachments = [],
  onRemoveAttachment,
  attachmentsEnabled = true,
  attachmentsDisabledReason = "",
  onDropFiles = null,
  showToolSelector = true,
  /* Memory V2 P0 secret gate: the tool selector is locked while the user is
     deciding about a detected credential, so the run's tool set cannot change
     out from under an approval. */
  toolSelectDisabled = false,
  selectedToolkits = [],
  toolkitOptionsOverride = null,
  pupuToolsOnly = false,
  pupuToolCapabilities = null,
  pupuToolEffects = false,
  offlineSkill = null,
  onToolkitsChange,
  showWorkspaceSelector = true,
  selectedWorkspaceIds = [],
  onWorkspaceIdsChange,
  selectedRecipeName = "Default",
  onSelectRecipe,
  recipeOptions = [],
  skeletonAgentOptions = [],
  selectedSkeletonAgentId = "",
  onSelectSkeletonAgent,
  interjectState,
  onQueueUndo,
  contextCompositionBundle = null,
  contextUsageView = null,
  /* Docked turn-mutation hold: the paused-change banner caps the composer,
     so the capsule squares its top corners while one is visible. */
  turnMutationHold = null,
  onTurnMutationRetry,
  onTurnMutationDiscard,
  /* The Builder's Test panel borrows this composer for one Agent: there is
     no other Agent to switch to, and the panel is narrow. */
  showAgentSelector = true,
  compact = false,
  /* A chat room (#556) borrows this composer for plain text: no "/" command
     palette and no command tokens, since nothing there runs them. */
  showCommands = true,
  /* "@" mentions, opened in the same palette as "/" commands: rows of
     { name: "@Name", description, renderIcon?, sourceLabel? }. A pick writes
     `${name} ` in place of the typed "@query". Null: "@" is plain text. */
  mentionItems = null,
  /* A chat room (#556) rests on one line, as a pill, and grows with what is
     typed; the chat's composer keeps its five-line card. */
  singleLine = false,
  /* Keep the disclaimer's line even when there is nothing to say, so the
     composer sits as far from the window's bottom as the chat's does. */
  reserveDisclaimerLine = false,
  /* Fluent emoji (#556): a picker beside the send button, and emoji drawn
     as Fluent pictures in the field itself. */
  fluentEmoji = false,
  /* A chat room (#484) puts one more round action before the emoji button
     (a function of the action colour) and its panel where the emoji
     picker opens. */
  extraAction = null,
  extraPanel = null,
}) => {
  const { t } = useTranslation();
  const placeholder = placeholderProp || t("chat.placeholder");
  const { theme, onThemeMode } = useContext(ConfigContext);
  const isDark = onThemeMode === "dark_mode";

  /* Retain the last hold through its exit animation so the docked banner
     collapses instead of vanishing; the capsule's top corners morph back in
     the same window. */
  const [retainedHold, setRetainedHold] = useState(null);
  const [holdOpen, setHoldOpen] = useState(false);
  useEffect(() => {
    if (turnMutationHold?.operationId) {
      setRetainedHold(turnMutationHold);
      setHoldOpen(true);
      return undefined;
    }
    setHoldOpen(false);
    const timer = setTimeout(() => setRetainedHold(null), 300);
    return () => clearTimeout(timer);
  }, [turnMutationHold]);
  const composerTopDocked = Boolean(retainedHold?.operationId) && holdOpen;
  const inputRef = useRef(null);

  /* #561 send morph: record where the composer box is right before the draft
     goes to onSend, so the message list can morph it into the new bubble.
     While that shape leaves, the emptied composer keeps its placeholder
     hidden for a moment so the two texts never overlap. */
  const [placeholderHushed, setPlaceholderHushed] = useState(false);
  const hushTimerRef = useRef(null);
  /* Stops a running voice recording; set by the mic button. */
  const voiceControlRef = useRef(null);
  const sendWithMorphOrigin = useCallback(() => {
    if (!onSend) return;
    // Sending while the mic is on ends the recording: the dictated text
    // already in the composer goes out with this message.
    voiceControlRef.current?.();
    const origin = captureSendOrigin({
      textarea: inputRef.current,
      text: value,
      // Active-run sends can queue or fall back to a new turn before the
      // origin TTL expires. They must stay instant even when the text matches.
      skip: isStreaming || composerTopDocked || attachments.length > 0,
    });
    if (origin) {
      clearTimeout(hushTimerRef.current);
      setPlaceholderHushed(true);
      hushTimerRef.current = setTimeout(
        () => setPlaceholderHushed(false),
        PLACEHOLDER_HUSH_MAX_MS,
      );
    }
    onSend();
  }, [onSend, value, isStreaming, composerTopDocked, attachments.length]);
  useEffect(() => {
    if (!placeholderHushed || value) return undefined;
    const timer = setTimeout(
      () => setPlaceholderHushed(false),
      PLACEHOLDER_HUSH_MS,
    );
    return () => clearTimeout(timer);
  }, [placeholderHushed, value]);
  useEffect(() => () => clearTimeout(hushTimerRef.current), []);
  const [focused, setFocused] = useState(false);
  const attachPanelRef = useRef(null);
  const [panelKbActive, setPanelKbActive] = useState(false);
  const [panelSelectorOpen, setPanelSelectorOpen] = useState(false);

  const { modelOptions, handleGroupToggle } = useChatInputModels({
    model_catalog: modelCatalog,
    selected_model_id: selectedModelId,
  });

  const { isDragging, handleDragOver, handleDragLeave, handleDrop } =
    useFileDropOverlay({
      on_drop_files: onDropFiles,
    });

  const color = theme?.color || "#222";
  const panelFocusBg = isDark
    ? "var(--pupu-surface, rgba(30, 30, 30, 1))"
    : "var(--pupu-surface, rgba(255,255,255,1))";
  const panelFocusShadow = isDark
    ? "0 4px 24px rgba(0,0,0,0.32), 0 1px 3px rgba(0,0,0,0.16)"
    : "0 4px 24px rgba(0,0,0,0.08), 0 1px 3px rgba(0,0,0,0.06)";

  const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
  /* keyboard focus in the attach panel (or an open selector dropdown)
     must keep the panel floated — otherwise opening a dropdown blurs the
     input and the row would retract underneath it */
  const chatActive =
    value.length > 0 ||
    focused ||
    hasAttachments ||
    panelKbActive ||
    panelSelectorOpen;

  /* ── Slash-command autocomplete menu (seed of PuPu's main command system) ── */
  const [commandMenuActiveIndex, setCommandMenuActiveIndex] = useState(0);
  const [commandMenuDismissed, setCommandMenuDismissed] = useState(false);
  const prevValueRef = useRef(value);
  /* The palette is a TREE now (#232). Its row order is no longer commandItems'
     order — folders add rows, and collapsing one removes several — so the menu
     reports what is actually on screen and the arrow keys walk that. */
  const [commandVisibleIds, setCommandVisibleIds] = useState([]);
  const [skillFolderState, setSkillFolderState] = useState(null);
  const commandExpandRef = useRef(null);
  const [organizerOpen, setOrganizerOpen] = useState(false);

  /* ── Inline command tokens (overlay-dyed; the value string is untouched) ── */
  const commandTokens = showCommands
    ? findCommandTokens(value, {
        isStreaming,
        selectedToolkits,
      })
    : [];
  const activeTokens = commandTokens.filter((t) => t.active);
  const activeCommandNames = activeTokens.map((t) => t.name);
  const { body: strippedBody } = showCommands
    ? extractCommands(value, {
        isStreaming,
        selectedToolkits,
      })
    : { body: value };

  /* Slash trigger at the caret (anywhere in the text) */
  const [slashTrigger, setSlashTrigger] = useState(null);
  const pendingCaretRef = useRef(null);

  const handleValueChange = useCallback(
    (nextValue, event) => {
      if (!onChange) return;
      const caret =
        event?.target && Number.isFinite(event.target.selectionStart)
          ? event.target.selectionStart
          : nextValue.length;
      const slash = showCommands ? detectSlashTrigger(nextValue, caret) : null;
      const mention =
        !slash && mentionItems ? detectMentionTrigger(nextValue, caret) : null;
      setSlashTrigger(
        slash
          ? { ...slash, kind: "command" }
          : mention
            ? { ...mention, kind: "mention" }
            : null,
      );
      onChange(nextValue);
    },
    [onChange, showCommands, mentionItems],
  );

  // restore the caret after a pick rewrote the value
  useEffect(() => {
    if (pendingCaretRef.current == null) return;
    const caret = pendingCaretRef.current;
    pendingCaretRef.current = null;
    const el = inputRef.current;
    if (el) {
      el.focus();
      try {
        el.setSelectionRange(caret, caret);
      } catch {
        /* detached or non-text state — ignore */
      }
    }
  }, [value]);

  /* dye active tokens as pills in the FloatingTextField mirror overlay —
     zero layout impact (boxShadow halo, no padding), so wrapping matches
     the transparent textarea text exactly */
  const renderCommandOverlay = useCallback(
    (text) => {
      if (!showCommands) return fluentEmoji ? renderFluentEmoji(text) : text;
      const tokens = findCommandTokens(text, {
        isStreaming,
        selectedToolkits,
      });
      if (tokens.length === 0) return text;
      const pillBg = isDark ? "rgba(120,200,150,0.16)" : "rgba(40,150,80,0.13)";
      const pillColor = isDark
        ? "rgba(160,230,180,0.98)"
        : "rgba(25,125,65,0.98)";
      const parts = [];
      let cursor = 0;
      tokens.forEach((token, index) => {
        if (token.start > cursor) parts.push(text.slice(cursor, token.start));
        parts.push(
          <ShadowSurface as="span"
            key={`${token.name}-${index}`}
            data-command-token={token.name}
            data-active={token.active}
            style={
              token.active
                ? {
                    color: pillColor,
                    backgroundColor: pillBg,
                    borderRadius: 4,
                    boxShadow: `0 0 0 3px ${pillBg}`,
                    boxDecorationBreak: "clone",
                    WebkitBoxDecorationBreak: "clone",
                  }
                : undefined
            }
          >
            {text.slice(token.start, token.end)}
          </ShadowSurface>,
        );
        cursor = token.end;
      });
      parts.push(text.slice(cursor));
      return parts;
    },
    [isStreaming, isDark, selectedToolkits, showCommands, fluentEmoji],
  );

  const [emojiOpen, setEmojiOpen] = useState(false);
  /* Mounted from opening until the panel's exit animation ends. */
  const [emojiMounted, setEmojiMounted] = useState(false);
  const closeEmoji = useCallback(() => setEmojiOpen(false), []);
  const emojiExited = useCallback(() => setEmojiMounted(false), []);
  const toggleEmoji = useCallback(() => {
    setEmojiOpen((was) => {
      if (!was) setEmojiMounted(true);
      return !was;
    });
  }, []);
  /* Insert at the caret (the field keeps its selection while the picker
     has focus), then hand the caret back just after the emoji. */
  const insertEmoji = useCallback(
    (glyph) => {
      if (!onChange) return;
      const el = inputRef.current;
      const current = value || "";
      const start = Number.isFinite(el?.selectionStart) ? el.selectionStart : current.length;
      const end = Number.isFinite(el?.selectionEnd) ? el.selectionEnd : start;
      pendingCaretRef.current = start + glyph.length;
      onChange(current.slice(0, start) + glyph + current.slice(end));
    },
    [onChange, value],
  );

  /* descriptions are i18n keys (default English; t() passes unknown raw
     strings through unchanged, so custom commands with literal text still
     render as-is) */
  const mentionOpen = slashTrigger?.kind === "mention";
  const mentionQuery = mentionOpen
    ? slashTrigger.query.slice(1).toLowerCase()
    : "";
  const commandItems = mentionOpen
    ? (mentionItems || []).filter((item) =>
        String(item.name).slice(1).toLowerCase().includes(mentionQuery),
      )
    : (
    slashTrigger
      ? listCommands(
          {
            isStreaming,
            activeCommands: activeCommandNames,
            selectedToolkits,
          },
          slashTrigger.query,
        )
      : []
  ).map((item) => ({ ...item, description: t(item.description) }));
  const commandMenuOpen =
    !commandMenuDismissed && !!slashTrigger && commandItems.length > 0;

  /* Re-read the user's categories each time the palette opens. It is the only
     moment they can have changed (the organizer is modal), so there is no bus
     to subscribe to and no stale tree to worry about mid-session. */
  const paletteOpen = !!slashTrigger && !mentionOpen;
  useEffect(() => {
    if (paletteOpen && !organizerOpen) {
      setSkillFolderState(getSkillFolderState());
    }
  }, [paletteOpen, organizerOpen]);

  /* Until the menu has rendered once, its order IS commandItems' order — that
     is what an unorganized library renders as. */
  const commandRowIds =
    commandVisibleIds.length > 0
      ? commandVisibleIds
      : commandItems.map((item) => item.name);

  // any edit to the input value re-arms the menu (clears a prior Escape
  // dismissal) and resets the highlighted row back to the top
  useEffect(() => {
    if (prevValueRef.current !== value) {
      prevValueRef.current = value;
      setCommandMenuDismissed(false);
      setCommandMenuActiveIndex(0);
    }
  }, [value]);

  // drop a stale trigger when the body no longer contains the typed token at
  // that position (e.g. the value was cleared externally after a send)
  useEffect(() => {
    if (!slashTrigger) return;
    const tokenInText = value.slice(
      slashTrigger.start,
      slashTrigger.start + slashTrigger.query.length,
    );
    if (tokenInText !== slashTrigger.query) setSlashTrigger(null);
  }, [value, slashTrigger]);

  const handleCommandPick = useCallback(
    (item) => {
      if (!item) return;
      if (onChange) {
        if (slashTrigger) {
          // replace the typed "/tok" IN PLACE with the canonical command +
          // a trailing space; the token dyes inline right where it stands
          const inserted = `${item.name} `;
          const nextValue =
            value.slice(0, slashTrigger.start) +
            inserted +
            value.slice(slashTrigger.start + slashTrigger.query.length);
          pendingCaretRef.current = slashTrigger.start + inserted.length;
          onChange(nextValue);
        } else {
          onChange(item.insertText ?? `${item.name} `);
        }
      }
      setSlashTrigger(null);
      setCommandMenuDismissed(true);
      setCommandMenuActiveIndex(0);
    },
    [onChange, slashTrigger, value],
  );

  const handleKeyDown = useCallback(
    (e) => {
      const pickCommandAt = (index) => {
        const id = commandRowIds[index];
        const item = commandItems.find((candidate) => candidate.name === id);
        if (item) handleCommandPick(item);
      };
      /* attach panel keyboard mode: keys are delegated to the panel until
         it reports "pass" (typing resumes) */
      if (panelKbActive) {
        const res = attachPanelRef.current?.handleKeyboardKey?.(e.key, {
          shift: e.shiftKey,
        });
        if (res === "handled") {
          e.preventDefault();
          return;
        }
      } else if (
        e.key === "ArrowUp" &&
        !commandMenuOpen &&
        !e.shiftKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        e.target &&
        e.target.selectionStart === 0 &&
        e.target.selectionEnd === 0
      ) {
        /* caret already at the very start — a second ArrowUp climbs into
           the attach panel (leftmost control) */
        if (attachPanelRef.current?.enterKeyboard?.()) {
          e.preventDefault();
          return;
        }
      }

      if (commandMenuOpen) {
        const rowCount = commandRowIds.length;
        const activeId = commandRowIds[commandMenuActiveIndex];
        const activeIsFolder = isFolderNodeId(activeId);
        const expandApi = commandExpandRef.current;

        if (e.key === "ArrowDown") {
          e.preventDefault();
          setCommandMenuActiveIndex((i) => (i + 1) % rowCount);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setCommandMenuActiveIndex((i) => (i - 1 + rowCount) % rowCount);
          return;
        }
        /* A category is a container, not a choice: Enter opens it rather than
           writing anything into the composer. Tab keeps the same meaning so
           the two never disagree about what the highlighted row does. */
        if (e.key === "Enter" || e.key === "Tab") {
          if (e.nativeEvent?.isComposing || e.isComposing) return;
          e.preventDefault();
          if (activeIsFolder) {
            expandApi?.toggle?.(activeId);
            return;
          }
          pickCommandAt(
            commandMenuActiveIndex < rowCount ? commandMenuActiveIndex : 0,
          );
          return;
        }
        if (e.key === "ArrowRight" && activeIsFolder) {
          if (expandApi && !expandApi.isExpanded(activeId)) {
            e.preventDefault();
            expandApi.expand(activeId);
            return;
          }
        }
        if (e.key === "ArrowLeft" && activeIsFolder) {
          if (expandApi && expandApi.isExpanded(activeId)) {
            e.preventDefault();
            expandApi.collapse(activeId);
            return;
          }
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setCommandMenuDismissed(true);
          return;
        }
      }

      // Backspace right after an active token (or its trailing space)
      // deletes the whole token atomically, like a chip.
      if (
        e.key === "Backspace" &&
        activeTokens.length > 0 &&
        e.target &&
        e.target.selectionStart === e.target.selectionEnd
      ) {
        const caret = e.target.selectionStart;
        const hit = activeTokens.find(
          (token) =>
            caret === token.end ||
            (caret === token.end + 1 && /\s/.test(value[token.end] || "")),
        );
        if (hit) {
          e.preventDefault();
          const cutEnd = caret; // token end, or end+1 including the space
          if (onChange)
            onChange(value.slice(0, hit.start) + value.slice(cutEnd));
          pendingCaretRef.current = hit.start;
          return;
        }
      }

      if (e.key === "Enter" && !e.shiftKey) {
        if (e.nativeEvent?.isComposing || e.isComposing) return;
        e.preventDefault();
        if (!sendDisabled && onSend) {
          sendWithMorphOrigin();
        }
      }
    },
    [
      onSend,
      sendWithMorphOrigin,
      sendDisabled,
      commandMenuOpen,
      commandItems,
      commandMenuActiveIndex,
      commandRowIds,
      handleCommandPick,
      activeTokens,
      value,
      onChange,
      panelKbActive,
    ],
  );

  /* One line is a pill: half the resting height, from the same textfield
     tokens FloatingTextField sizes itself with. Taller, it stays a softly
     rounded card at that radius. */
  const tf = theme?.textfield || {};
  const composerRadius = singleLine
    ? (Math.round((tf.fontSize || 16) * (tf.lineHeight || 1.5)) +
        2 * (tf.padding ?? 12)) /
      2
    : 22;

  const handleClear = () => {
    if (onChange) {
      onChange("");
    }
  };

  /* Dictated text is written live into the composer while the user speaks:
     it fills the span between what was before and after the caret when
     recording started, and later results may rewrite that span. A space is
     added only where two Latin words would otherwise run together. If the
     composer changes under dictation (typed, sent, cleared), that text is
     kept and only words that arrive afterwards are appended to it. */
  const valueRef = useRef(value);
  valueRef.current = value;
  const voiceLiveRef = useRef(null);
  /* The composer value at the moment the user last typed, clicked or moved
     the caret in the textarea. */
  const userCaretRef = useRef(null);
  const noteUserCaret = (event) => {
    if (event.target === inputRef.current) userCaretRef.current = event.target.value;
  };
  const voiceHandlers = useMemo(() => {
    if (!onChange) return undefined;
    const write = (text) => {
      const live = voiceLiveRef.current;
      if (!live) return null;
      const current = valueRef.current || "";
      if (current !== live.written) {
        live.before = current;
        live.after = "";
        live.skip = live.text;
      }
      live.text = text;
      let shared = 0;
      while (
        shared < text.length &&
        shared < live.skip.length &&
        text[shared] === live.skip[shared]
      ) {
        shared += 1;
      }
      const tail = live.skip ? text.slice(shared).trimStart() : text;
      const gap =
        /[A-Za-z0-9.,!?]$/.test(live.before) && /^[A-Za-z0-9]/.test(tail) ? " " : "";
      const next = `${live.before}${gap}${tail}${live.after}`;
      live.written = next;
      valueRef.current = next;
      if (next !== current) onChange(next);
      return live.before.length + gap.length + tail.length;
    };
    return {
      controlRef: voiceControlRef,
      onStart: () => {
        const current = valueRef.current || "";
        // The caret counts only if the user placed it in the text as it is
        // now; a restored draft or a value set by the app gets dictation at
        // the end. The textarea keeps its caret after the mic takes focus.
        const caret = inputRef.current?.selectionStart;
        const at =
          userCaretRef.current === current &&
          Number.isInteger(caret) &&
          caret <= current.length
            ? caret
            : current.length;
        voiceLiveRef.current = {
          before: current.slice(0, at),
          after: current.slice(at),
          written: current,
          text: "",
          skip: "",
        };
      },
      onUpdate: (text) => {
        write(text || "");
      },
      onFinal: (text) => {
        const caret = write(text || "");
        voiceLiveRef.current = null;
        if (caret === null) return;
        requestAnimationFrame(() => {
          const node = inputRef.current;
          if (!node?.focus) return;
          node.focus();
          node.setSelectionRange?.(caret, caret);
        });
      },
    };
  }, [onChange]);

  const actionButtons = (
    <InputActionButtons
      value={strippedBody}
      color={color}
      isDark={isDark}
      isStreaming={isStreaming}
      sendDisabled={sendDisabled}
      onClear={handleClear}
      onSend={sendWithMorphOrigin}
      onStop={onStop}
      voiceHandlers={voiceHandlers}
    />
  );

  return (
    <div
      onKeyUpCapture={noteUserCaret}
      onMouseUpCapture={noteUserCaret}
      style={{
        flexShrink: 0,
        padding: compact ? 0 : "0px 20px 16px",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
      }}
    >
      <div
        style={{
          width: "100%",
          maxWidth: 780,
          padding: compact ? 0 : "0 20px",
          boxSizing: "border-box",
        }}
      >
        <div
          style={{ position: "relative" }}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          {extraPanel}
          {fluentEmoji && (emojiOpen || emojiMounted) && (
            <EmojiPickerPanel
              open={emojiOpen}
              onPick={insertEmoji}
              onClose={closeEmoji}
              onExited={emojiExited}
            />
          )}
          {isDragging && (
            <div
              style={{
                position: "absolute",
                inset: 0,
                borderRadius: 22,
                border: `2px dashed ${
                  isDark ? "rgba(255,255,255,0.35)" : "rgba(0,0,0,0.22)"
                }`,
                backgroundColor: isDark
                  ? "rgba(0,0,0,0.5)"
                  : "rgba(255,255,255,0.80)",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                zIndex: 20,
                pointerEvents: "none",
              }}
            >
              <span
                style={{
                  fontSize: 13,
                  color: isDark ? "rgba(255,255,255,0.6)" : "rgba(0,0,0,0.42)",
                  userSelect: "none",
                  WebkitUserSelect: "none",
                }}
              >
                Drop files to attach
              </span>
            </div>
          )}
          <FloatingTextField
            textarea_ref={inputRef}
            aria_label={placeholder}
            value={value}
            min_rows={singleLine ? 1 : compact ? 3 : 5}
            max_display_rows={singleLine ? 6 : compact ? 7 : 9}
            set_value={handleValueChange}
            placeholder={placeholderHushed ? "" : placeholder}
            overlay_render={renderCommandOverlay}
            on_focus={() => setFocused(true)}
            on_blur={() => {
              setFocused(false);
              setSlashTrigger(null);
              attachPanelRef.current?.exitKeyboard?.();
            }}
            on_key_down={handleKeyDown}
            content_section={
              showAttachments || commandMenuOpen ? (
                <CommandPalettePanel
                  open={commandMenuOpen}
                  query={slashTrigger?.query || "/"}
                  items={commandItems}
                  activeIndex={commandMenuActiveIndex}
                  onPick={handleCommandPick}
                  onHoverId={(nodeId) =>
                    setCommandMenuActiveIndex(
                      Math.max(0, commandRowIds.indexOf(nodeId)),
                    )
                  }
                  onVisibleChange={setCommandVisibleIds}
                  folderState={mentionOpen ? null : skillFolderState}
                  expandRef={commandExpandRef}
                  hintLabel={mentionOpen ? "MEMBERS" : undefined}
                  onOrganize={
                    mentionOpen
                      ? null
                      : () => {
                          setCommandMenuDismissed(true);
                          setOrganizerOpen(true);
                        }
                  }
                  organizeLabel={t("commands.organize_action")}
                  visibleRowCount={commandVisibleIds.length}
                  isDark={isDark}
                >
                  {showAttachments ? (
                    <AttachPanel
                      ref={attachPanelRef}
                      onKeyboardActiveChange={setPanelKbActive}
                      onSelectorOpenChange={setPanelSelectorOpen}
                      onRequestInputFocus={() => inputRef.current?.focus()}
                      color={color}
                      active={chatActive}
                      focused={focused}
                      focusBg={panelFocusBg}
                      focusShadow={panelFocusShadow}
                      onAttachFile={onAttachFile}
                      onAttachLink={onAttachLink}
                      onAttachScreenshot={onAttachScreenshot}
                      modelOptions={modelOptions}
                      showModelSelector={showModelSelector}
                      selectedModelId={selectedModelId}
                      onSelectModel={onSelectModel}
                      reasoningEffortOptions={reasoningEffortOptions}
                      selectedReasoningEffort={selectedReasoningEffort}
                      defaultReasoningEffort={defaultReasoningEffort}
                      onSelectReasoningEffort={onSelectReasoningEffort}
                      contextWindowPresets={contextWindowPresets}
                      selectedContextWindow={selectedContextWindow}
                      defaultContextWindow={defaultContextWindow}
                      maxContextWindow={maxContextWindow}
                      onSelectContextWindow={onSelectContextWindow}
                      onGroupToggle={handleGroupToggle}
                      modelSelectDisabled={modelSelectDisabled}
                      isDark={isDark}
                      attachmentsEnabled={attachmentsEnabled}
                      attachmentsDisabledReason={attachmentsDisabledReason}
                      attachments={attachments}
                      onRemoveAttachment={onRemoveAttachment}
                      isStreaming={isStreaming}
                      showToolSelector={showToolSelector}
                      toolSelectDisabled={toolSelectDisabled}
                      selectedToolkits={selectedToolkits}
                      toolkitOptionsOverride={toolkitOptionsOverride}
                      pupuToolsOnly={pupuToolsOnly}
                      pupuToolCapabilities={pupuToolCapabilities}
                      pupuToolEffects={pupuToolEffects}
                      offlineSkill={offlineSkill}
                      onToolkitsChange={onToolkitsChange}
                      showWorkspaceSelector={showWorkspaceSelector}
                      selectedWorkspaceIds={selectedWorkspaceIds}
                      onWorkspaceIdsChange={onWorkspaceIdsChange}
                      selectedRecipeName={selectedRecipeName}
                      onSelectRecipe={onSelectRecipe}
                      recipeOptions={recipeOptions}
                      skeletonAgentOptions={skeletonAgentOptions}
                      showAgentSelector={showAgentSelector}
                      selectedSkeletonAgentId={selectedSkeletonAgentId}
                      onSelectSkeletonAgent={onSelectSkeletonAgent}
                      queueItems={interjectState?.queueItems || []}
                      onQueueUndo={onQueueUndo}
                      contextCompositionBundle={contextCompositionBundle}
                      contextUsageView={contextUsageView}
                    />
                  ) : null}
                </CommandPalettePanel>
              ) : null
            }
            above_section={
              retainedHold ? (
                <TurnMutationQuarantine
                  hold={retainedHold}
                  open={holdOpen}
                  isDark={isDark}
                  onRetry={onTurnMutationRetry}
                  onDiscard={onTurnMutationDiscard}
                />
              ) : null
            }
            force_content_active={chatActive}
            functional_section={
              fluentEmoji ? (
                /* The pill's end is a half circle; the send circle sits on
                   its centre. InputActionButtons pulls itself out by 6px on
                   every side (margin -6), which the field would otherwise
                   measure as a smaller box and centre off by that much: the
                   6px padding gives the field the button's true size back.
                   Every glyph gap in this row (thread to emoji, emoji
                   to mic, mic to the send circle; a badge not counted)
                   is the same: the mic and the send circle sit closer than two
                   glyphs' boxes, so the emoji only keeps a small margin. */
                <div style={{ display: "flex", alignItems: "center" }}>
                  {typeof extraAction === "function" ? extraAction(color) : extraAction}
                  <EmojiPickerToggle
                    open={emojiOpen}
                    onToggle={toggleEmoji}
                    label={t("emoji.button")}
                    color={color}
                    style={{ marginRight: 3.5 }}
                  />
                  <div style={{ padding: 6 }}>
                    {actionButtons}
                  </div>
                </div>
              ) : (
                actionButtons
              )
            }
            style={{
              width: "100%",
              margin: 0,
              borderRadius: composerTopDocked
                ? `0px 0px ${composerRadius}px ${composerRadius}px`
                : composerRadius,
              /* border: textfield's own default (theme-aware); softness
                 comes from the wider, lower-alpha shadow */
              boxShadow: isDark
                ? "0 8px 32px rgba(0,0,0,0.35), 0 2px 8px rgba(0,0,0,0.18)"
                : "0 8px 32px rgba(0,0,0,0.06), 0 2px 8px rgba(0,0,0,0.04)",
              boxShadowFocus: isDark
                ? "0 14px 44px rgba(0,0,0,0.4), 0 4px 12px rgba(0,0,0,0.2)"
                : "0 14px 44px rgba(0,0,0,0.08), 0 4px 10px rgba(0,0,0,0.05)",
              position: "relative",
              zIndex: 2,
              /* frosted: the themed surface at ~palette-family alpha, with
                 the same blur the palette panels use */
              backgroundColor: isDark
                ? "color-mix(in srgb, var(--pupu-surface, rgb(30, 30, 30)) 60%, transparent)"
                : "color-mix(in srgb, var(--pupu-surface, rgb(255, 255, 255)) 72%, transparent)",
              backdropFilter: "blur(20px) saturate(130%)",
            }}
          />
        </div>

        {(disclaimer || reserveDisclaimerLine) && (
          <div
            style={{
              textAlign: "center",
              fontSize: 11,
              fontFamily: theme?.font?.fontFamily || "inherit",
              color: theme?.color || "#222",
              opacity: onThemeMode === "dark_mode" ? 0.3 : 0.4,
              paddingTop: 8,
              userSelect: "none",
              WebkitUserSelect: "none",
            }}
          >
            {disclaimer || "\u00A0"}
          </div>
        )}
      </div>

      {/* The organizer is opened from the palette's foot and portals to body,
          so it outlives the overlay that launched it. */}
      <SkillOrganizerModal
        open={organizerOpen}
        onClose={() => setOrganizerOpen(false)}
        isDark={isDark}
      />
    </div>
  );
};

export default memo(ChatInput);
