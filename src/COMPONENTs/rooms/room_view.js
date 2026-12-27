import { memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { ConfigContext } from "../../CONTAINERs/config/context";
import Icon from "../../BUILTIN_COMPONENTs/icon/icon";
import Button from "../../BUILTIN_COMPONENTs/input/button";
import ChatInput from "../chat-input/chat_input";
import { Z } from "../../BUILTIN_COMPONENTs/layer/z_layers";
import { titleBarTrail } from "../../BUILTIN_COMPONENTs/electron/title_bar_trail";
import { TOP_BAR_HEIGHT } from "../../BUILTIN_COMPONENTs/electron/title_bar";
import usePresentationPlatform from "../../BUILTIN_COMPONENTs/mini_react/use_presentation_platform";
import useWindowFullscreen from "../../BUILTIN_COMPONENTs/mini_react/use_window_fullscreen";
import { useTranslation } from "../../BUILTIN_COMPONENTs/mini_react/use_translation";
import useReducedMotion from "../../BUILTIN_COMPONENTs/mini_react/use_reduced_motion";
import { CONTROL_RADIUS, statusColor } from "../agents/pages/recipes_page/detail_panel/panel_style";
import { DETAIL_RADIUS } from "../agents/pages/recipes_page/canvas_chrome";
import { SIDE_MENU_WIDTH, sideMenuWidthCss } from "../../SERVICEs/side_menu_width";
import {
  PILL,
  RoomAvatar,
  agentReach,
  isListening,
  RoomMarkdown,
  RoomRichText,
  RoomTag,
  platformLabel,
  useRoomPalette,
} from "./room_atoms";
import { buildThread, buildTranscript, mentionsInText, threadReplyStates } from "./room_transcript";
import InlineThread, {
  createThreadDock,
  createThreadRootsOff,
  THREAD_MOTION_MS,
  THREAD_HEAD_TOP,
  RootToggle,
  ThreadHead,
  ThreadReplyButton,
  useThreadDocked,
  useThreadRootOff,
  useWatchThreadRoot,
  waitsOnOwner,
} from "./room_thread_inline";
import { keepEqual, useRoomFeed } from "./use_room_feed";
import { useRoomWindow } from "./use_room_window";
import {
  getRoomsState,
  newClientMessageId,
  roomsClient,
  setRoomRead,
  consumeRoomsIntent,
  useRoomsState,
} from "../../SERVICEs/rooms_store";
import {
  readRoomDraftQuotes,
  readRoomDraftText,
  roomDraftKey,
  writeRoomDraftQuotes,
  writeRoomDraftText,
} from "../../SERVICEs/room_drafts";
import {
  cancelMessageMark,
  clearMessageFocus,
  markMessageNode,
  useMessageFocusRequest,
} from "../../SERVICEs/message_focus";
import RoomMembersPopover from "./room_members_popover";
import ArcSpinner from "../../BUILTIN_COMPONENTs/spinner/arc_spinner";
import { userBubbleSurface } from "../chat-bubble/user_bubble_style";
import { useSendMorph } from "../chat-messages/send_morph/use_send_morph";
import MessageMinimap, { MINIMAP_STACK_WIDTH } from "../chat-messages/components/message_minimap";
import { computeLandingTop, TOP_LANDING_MARGIN } from "../chat-messages/message_viewport_geometry";
import {
  readChatReadingPosition,
  writeChatReadingPosition,
} from "../../SERVICEs/chat_reading_position";
import EmojiPickerPanel from "../emoji/emoji_picker";
import { ReactionAddButton, ReactionChips, TypingIndicator, useRowHover } from "./room_reactions";
import MessageBlocks from "../message-blocks/message_blocks";
import {
  ComposerQuote,
  QUOTE_LIMIT,
  QuoteButton,
  RoomQuote,
  SelectionQuotePill,
  excerptOf,
  sameQuote,
} from "./room_quote";
import { MessageActionMenu, MessageActionParentChip, MessageActionTextButton } from "./room_message_actions";
import { ComposerFiles, MAX_FILE_BYTES, MAX_FILES, RoomFiles } from "./room_files";
import { WaitingCard } from "./room_waiting";
import { summarizeThreads, useComposerThreads } from "./room_thread_overview";
import {
  ensureRoomThreadFloor,
  markRoomThreadsRead,
  roomThreadReadsSnapshot,
  subscribeRoomThreadReads,
} from "../../SERVICEs/room_thread_reads";
import { TaskLanes } from "./room_task";
import { PollCard } from "./room_poll";

/* A chat room (#556), layout A "conversation": the owner's messages on the
   right, everyone else's on the left with avatar, name and platform; who is
   here in the app's top bar; a text-only composer that mentions members with
   "@". Text only, no files; an agent may edit its own message (its live
   progress and checklist blocks), which shows here as the message
   changing, marked edited. */

const COLUMN_WIDTH = 720;
const SIDE_PADDING = 24;
/* The chat's scrollbar runs down the right edge (#484): wide views keep the
   column centred clear of it; a narrow one moves the column's right edge
   off it, as a chat does. */
const RIGHT_PADDING = `max(${SIDE_PADDING}px, calc(${MINIMAP_STACK_WIDTH + 8}px - max(0px, (100% - ${COLUMN_WIDTH + 2 * SIDE_PADDING}px) / 2)))`;
/* How close to the end still counts as the bottom. */
const BOTTOM_SLACK = 40;
/* Frames a jump keeps re-landing on its row while rows around it settle
   their heights (rows off screen skip layout and carry an estimate). */
const LANDING_SETTLE_FRAMES = 30;
const REACT_ERROR_MS = 4000;
const REACT_ERRORS = {
  too_many_reactions: "rooms.reactions.too_many",
  invalid_emoji: "rooms.reactions.invalid",
};
const TEXT_LIMIT_BYTES = 32 * 1024;

/* One formatter for every row: toLocaleTimeString builds a new one per
   call, which a few hundred rows feel on each draw. */
let timeFormat = null;
const formatTime = (ms) => {
  if (!Number.isFinite(ms)) return "";
  try {
    if (!timeFormat) timeFormat = new Intl.DateTimeFormat([], { hour: "2-digit", minute: "2-digit" });
    return timeFormat.format(new Date(ms));
  } catch {
    return "";
  }
};

/* Rows the window cannot see skip layout and paint (a resize relays out
   only what shows); a row keeps the height it last had while off screen. */
const ROW_VISIBILITY = { contentVisibility: "auto", containIntrinsicSize: "auto 80px" };
/* A row skips its paint while off screen, which clips what it paints to
   its own box. A root whose thread is open is not skipped: its thread's
   field casts a shadow past the row's foot (#484). Nor is one whose
   thread is still folding: skipped from the fold's first frame, a root
   with its root gone above the view would lay out at its stand-in
   height, and the room would clamp its scroll to that. Nor is a reply in
   a thread: the thread's height has to be true when it opens or folds. */
const rowVisibility = (thread, reacting) =>
  thread?.open || thread?.folding || reacting?.threadRoot != null ? null : ROW_VISIBILITY;

const SystemLine = memo(({ item }) => {
  const c = useRoomPalette();
  return (
    <div
      data-testid="room-system-line"
      data-message-id={item.key}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        fontSize: 12,
        color: item.tone ? statusColor(item.tone, c.isDark) : c.muted,
        padding: "2px 0",
        ...ROW_VISIBILITY,
      }}
    >
      <span style={{ flex: 1, height: 1, background: c.hairline }} />
      <span style={{ textAlign: "center" }}>
        {item.text} · {formatTime(item.createdAt)}
      </span>
      <span style={{ flex: 1, height: 1, background: c.hairline }} />
    </div>
  );
});

const KindTag = ({ kind }) => {
  const { t } = useTranslation();
  /* A waiting card says what it waits on and whether it was answered, so a
     header tag would only repeat it, and say "Waiting" after the answer (#644). */
  if (!kind || kind === "message" || kind === "waiting" || kind === "poll") return null;
  const tone = kind === "handoff" || kind === "status" || kind === "task" ? "busy" : kind === "question" ? "wait" : null;
  return <RoomTag tone={tone}>{t(`rooms.kind.${kind}`)}</RoomTag>;
};

/* What a message row needs for its reactions: the chips, under the
   message, and its hover actions, a floating card (#484) that takes no
   room between messages. `menu(side)` draws the card where the row wants
   it. A send Main has not logged yet has no seq, so it cannot be reacted to. */
const useReactionSlot = ({ item, reacting, reactions, pickerOpen, threadOpen = false, threadHot = false }) => {
  const { t } = useTranslation();
  const { hover, rowProps } = useRowHover();
  const rootOff = useThreadRootOff(reacting?.threadRootsOff, reacting?.onCollapseThread ? reacting.threadRoot : null);
  const canReact = item.seq != null && Boolean(reacting);
  const active = hover || pickerOpen;
  if (!canReact) return { rowProps, chips: null, menu: () => null, active: hover };
  /* A thread opens from any message in the room; inside a thread there is
     no thread of a thread. */
  /* A thread's root and the reply you are on show their menus together
     (#484): the root's, with the thread's Collapse first in words, the
     reply's with what is its own. Once the root has gone above the view,
     its Collapse comes down into the reply's card, under the root's face. */
  const shown = active || (threadOpen && threadHot);
  const collapse = threadOpen && reacting.onToggleThread ? (node) => reacting.onToggleThread(item.seq, node) : null;
  const parentCollapse = rootOff && reacting.onCollapseThread ? (node) => reacting.onCollapseThread(node) : null;
  const menu = (side) => (
    <MessageActionMenu shown={shown} side={side}>
      {parentCollapse && (
        <MessageActionParentChip
          member={reacting.rootMember}
          label={t("rooms.thread_inline.collapse")}
          shown={shown}
          onClick={(e) => parentCollapse(e.currentTarget)}
        />
      )}
      {collapse && (
        <MessageActionTextButton
          testId="room-thread-collapse"
          label={t("rooms.thread_inline.collapse")}
          icon="arrow_up"
          shown={shown}
          onClick={(e) => collapse(e.currentTarget)}
        />
      )}
      {reacting.onQuote && <QuoteButton visible={shown} onQuote={() => reacting.onQuote(item)} />}
      <ReactionAddButton
        visible={hover || (threadOpen && threadHot)}
        open={pickerOpen}
        onOpen={(rect) => reacting.onOpenPicker(item.seq, rect, item.isOwner ? "right" : "left")}
      />
      {reacting.onOpenThread && item.type === "message" && (
        <ThreadReplyButton visible={shown} onOpen={() => reacting.onOpenThread(item.seq)} />
      )}
    </MessageActionMenu>
  );
  const hasChips = Boolean(reactions?.length);
  return {
    rowProps,
    chips: hasChips ? (
      <ReactionChips
        reactions={reactions}
        ownerId={reacting.ownerId}
        membersById={reacting.membersById}
        onToggle={(emoji, on) => reacting.onReact(item.seq, emoji, on)}
        align={item.isOwner ? "end" : "start"}
      />
    ) : null,
    menu,
    active,
  };
};

/* A start report (kind status) is a heads-up, not the answer: smaller, two
   lines at most until opened. */
const STATUS_CLAMP_CHARS = 120;
const StatusText = ({ item }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const long = item.text.length > STATUS_CLAMP_CHARS || item.text.split("\n").length > 2;
  return (
    <div data-testid="room-status-text" style={{ fontSize: 13, lineHeight: 1.5, color: c.muted }}>
      {long && !open ? (
        /* Two plain lines while closed; Markdown once opened. */
        <div
          style={{
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
            display: "-webkit-box",
            WebkitLineClamp: 2,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          <RoomRichText text={item.text} mentionNames={item.mentionNames} quietNames={item.quietNames} />
        </div>
      ) : (
        <RoomMarkdown
          text={item.text}
          mentionNames={item.mentionNames}
          quietNames={item.quietNames}
          fontSize={13}
          lineHeight={1.5}
          color={c.muted}
        />
      )}
      {long && (
        <button
          type="button"
          data-testid="room-status-toggle"
          onClick={() => setOpen((v) => !v)}
          style={{ border: "none", background: "none", padding: 0, marginTop: 2, fontSize: 11, color: c.accent, cursor: "pointer", fontFamily: "inherit" }}
        >
          {t(open ? "rooms.status.less" : "rooms.status.more")}
        </button>
      )}
    </div>
  );
};

/* A message its sender changed after sending: a quiet word under it, with
   the time of the latest change on hover. */
const EditedMark = ({ at }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  return (
    <div
      data-testid="room-message-edited"
      title={Number.isFinite(at) ? formatTime(at) : undefined}
      style={{ fontSize: 11, color: c.muted, marginTop: 3 }}
    >
      {t("rooms.edited")}
    </div>
  );
};

/* A root's thread, in place under it (#484). `thread` is the room's view of
   it: open or not, its replies, and its field. */
const RowThread = ({ item, thread, reacting, railTop, lit = false }) =>
  thread && reacting?.onToggleThread ? (
    <InlineThread
      root={item}
      dock={reacting.threadDock}
      rootSeq={item.seq}
      replies={thread.replies}
      membersById={reacting.membersById}
      ownerId={reacting.ownerId}
      pollsBySeq={thread.pollsBySeq}
      open={thread.open}
      onToggle={(node) => reacting.onToggleThread(item.seq, node)}
      onOpenAt={(seq) => reacting.onJump(seq, item.seq)}
      renderReply={thread.renderReply}
      composer={thread.composer}
      railTop={railTop}
      lit={lit}
    />
  ) : null;

/* An open thread's root holds at the top as one line once it gets there
   (#484): first in the root's row, so it holds from the root's own top. */
const RowThreadHead = ({ item, thread, reacting }) =>
  thread?.open && reacting?.onToggleThread && reacting.threadDock ? (
    <ThreadHead
      root={item}
      count={thread.replies.length}
      dock={reacting.threadDock}
      onCollapse={(node) => reacting.onToggleThread(item.seq, node)}
    />
  ) : null;

const OwnerMessage = memo(({ item, membersById, reacting, reactions, pickerOpen, thread = null }) => {
  const c = useRoomPalette();
  const threadArea = useRowHover();
  const slot = useReactionSlot({ item, reacting, reactions, pickerOpen, threadOpen: Boolean(thread?.open), threadHot: threadArea.hover });
  const hoverRef = useRef(null);
  useWatchThreadRoot(reacting?.threadRootsOff, item.seq, hoverRef, Boolean(thread?.open));
  const reducedMotion = useReducedMotion();
  /* While the send morph flies into this bubble it hides the bubble; the
     time and read line under it waits too, then fades in where the shape
     lands. Written to the node, as the morph does, so no frame shows the
     line under an empty space. */
  const bubbleRef = useRef(null);
  const footerRef = useRef(null);
  useLayoutEffect(() => {
    const bubble = bubbleRef.current;
    const footer = footerRef.current;
    if (!bubble || !footer || typeof MutationObserver === "undefined") return undefined;
    let hidden = false;
    const sync = () => {
      const next = bubble.style.visibility === "hidden";
      if (next === hidden) return;
      hidden = next;
      footer.style.transition = hidden ? "none" : "opacity 180ms ease";
      footer.style.opacity = hidden ? "0" : "";
    };
    const observer = new MutationObserver(sync);
    observer.observe(bubble, { attributes: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
  return (
    <div
      data-testid="room-message-owner"
      data-message-id={item.key}
      data-seq={item.seq ?? undefined}
      data-pending={item.pending ? "true" : undefined}
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "flex-end",
        marginTop: item.grouped ? -12 : 0,
        ...rowVisibility(thread, reacting),
      }}
    >
      <RowThreadHead item={item} thread={thread} reacting={reacting} />
      {/* The whole line is the hover area; the bubble keeps its own width,
          whatever the time and read line under it says. Its thread is not:
          a reply there has a menu of its own (#484). */}
      <div
        ref={hoverRef}
        data-testid="room-message-hover"
        {...slot.rowProps}
        style={{ alignSelf: "stretch", display: "flex", flexDirection: "column", alignItems: "flex-end" }}
      >
      {/* A message of files only (#588) has no bubble, just its files. */}
      {(item.text || item.quoteShown || item.quotes.length > 0 || !item.attachments) && (
      <div style={{ position: "relative", maxWidth: "78%" }}>
      {slot.menu("start")}
      {/* The composer's box flies into this bubble when it is sent (#561). */}
      <div
        ref={bubbleRef}
        data-send-morph-target="true"
        data-mm-flash-side="right"
        style={{
          padding: "9px 15px",
          borderRadius: DETAIL_RADIUS,
          /* The same card as the user's message in the main chat (#484). */
          ...userBubbleSurface(c.isDark),
          color: c.text,
          minWidth: 0,
        }}
      >
        <QuoteCards item={item} reacting={reacting} inBubble />
        <RoomMarkdown text={item.text} mentionNames={item.mentionNames} quietNames={item.quietNames} />
      </div>
      </div>
      )}
      {item.attachments && (
        <div
          style={{
            position: "relative",
            maxWidth: "78%",
            marginTop: item.text || item.quoteShown || item.quotes.length ? 6 : 0,
          }}
        >
          {!(item.text || item.quoteShown || item.quotes.length) && slot.menu("start")}
          <RoomFiles files={item.attachments} align="end" />
        </div>
      )}
      {slot.chips}
      <div
        ref={footerRef}
        style={{
          display: "flex",
          justifyContent: "flex-end",
          alignItems: "center",
          minHeight: 22,
          fontSize: 11,
          color: c.muted,
          marginTop: 2,
        }}
      >
        {/* Shown only while the line is hovered (or its picker is open):
            your own time need not sit under every bubble. Who has seen it
            is not listed here: an @ed agent reacts to the message, so the
            chips say it (a list per agent grew long with @all).
            Its space stays, so hovering moves nothing. The morph above
            fades the outer line; this inner one is the hover's. */}
        <div
          data-testid="room-owner-meta"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 6,
            opacity: slot.active ? 1 : 0,
            transition: reducedMotion ? "none" : "opacity 140ms ease",
          }}
        >
          <span>{formatTime(item.createdAt)}</span>
        </div>
        {item.thread && thread && reacting?.onToggleThread && (
          <RootToggle
            count={item.thread.count}
            open={thread.open}
            hover={slot.active}
            onToggle={(node) => reacting.onToggleThread(item.seq, node)}
          />
        )}
      </div>
      </div>
      {/* Your own message's thread hangs under it from the right, where
          the message is; the rail starts at the thread's top. */}
      {thread && (
        <div {...threadArea.rowProps} style={{ position: "relative", alignSelf: "flex-end", width: "min(100%, 600px)" }}>
          <RowThread item={item} thread={thread} reacting={reacting} railTop={0} lit={Boolean(thread.open) && threadArea.hover} />
        </div>
      )}
    </div>
  );
});

/* What a message quotes: the message it answers (when shown), then the
   others it points at (#593). With more than one card, each keeps to one
   line. Pressing one jumps to that message, into its thread if it lives
   in one. */
const QuoteCards = ({ item, reacting, inBubble = false }) => {
  const cards = [
    ...(item.quoteShown
      ? [{ key: "reply", seq: item.quoteSeq, name: item.quoteName, text: item.quoteText, excerpt: Boolean(item.excerpt), threadRoot: null }]
      : []),
    ...item.quotes.map((q, i) => ({ key: `q-${i}`, ...q })),
  ];
  if (!cards.length) return null;
  const lines = cards.length > 1 ? 1 : 2;
  return cards.map((q) => (
    <RoomQuote
      key={q.key}
      inBubble={inBubble}
      name={q.name}
      text={q.text}
      excerpt={q.excerpt}
      lines={lines}
      onJump={() => reacting?.onJump?.(q.seq, q.threadRoot)}
    />
  ));
};

const MemberMessage = memo(({ item, reacting, reactions, poll, pickerOpen, thread = null }) => {
  const c = useRoomPalette();
  const sender = item.sender;
  const threadArea = useRowHover();
  const slot = useReactionSlot({ item, reacting, reactions, pickerOpen, threadOpen: Boolean(thread?.open), threadHot: threadArea.hover });
  const hoverRef = useRef(null);
  useWatchThreadRoot(reacting?.threadRootsOff, item.seq, hoverRef, Boolean(thread?.open));
  return (
    <div data-testid="room-message" data-message-id={item.key} data-seq={item.seq ?? undefined} style={{ position: "relative", marginTop: item.grouped ? -12 : 0, ...rowVisibility(thread, reacting) }}>
      <RowThreadHead item={item} thread={thread} reacting={reacting} />
      {/* The message is the hover area, not its thread: a reply there has
          a menu of its own, shown beside the root's (#484). */}
      <div ref={hoverRef} data-testid="room-message-hover" {...slot.rowProps} style={{ position: "relative" }}>
      {slot.menu("end")}
      <div style={{ display: "flex", gap: 10, maxWidth: "86%" }}>
      <div style={{ width: 30, flexShrink: 0 }}>
        {!item.grouped && <RoomAvatar member={sender} size={30} />}
      </div>
      <div data-mm-flash-side="gutter" style={{ minWidth: 0, position: "relative" }}>
        {!item.grouped && (
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 3, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, fontWeight: 500, color: c.text }}>{item.senderName}</span>
            {sender?.kind === "agent" && platformLabel(sender.platform) && <RoomTag>{platformLabel(sender.platform)}</RoomTag>}
            <KindTag kind={item.kind} />
            <span style={{ fontSize: 11, color: c.muted }}>{formatTime(item.createdAt)}</span>
            {item.thread && thread && reacting?.onToggleThread && (
              <RootToggle
                count={item.thread.count}
                open={thread.open}
                hover={slot.active}
                onToggle={(node) => reacting.onToggleThread(item.seq, node)}
              />
            )}
          </div>
        )}
        <QuoteCards item={item} reacting={reacting} />
        {item.kind === "status" ? (
          <StatusText item={item} />
        ) : item.kind === "waiting" ? (
          <WaitingCard item={item} roomId={reacting?.roomId} />
        ) : item.kind === "poll" ? (
          <PollCard
            item={item}
            state={poll}
            ownerId={reacting?.ownerId}
            membersById={reacting?.membersById}
            onVote={reacting?.onVote}
            onClose={reacting?.onClosePoll}
          />
        ) : (
          <RoomMarkdown text={item.text} mentionNames={item.mentionNames} quietNames={item.quietNames} />
        )}
        {item.attachments && <RoomFiles files={item.attachments} style={{ marginTop: item.text ? 6 : 0 }} />}
        {item.blocks && <MessageBlocks blocks={item.blocks} style={{ marginTop: 6 }} />}
        {item.kind === "task" && item.lanes && (
          <TaskLanes
            lanes={item.lanes}
            membersById={reacting?.membersById}
            onOpen={reacting?.onToggleThread ? () => reacting.onToggleThread(item.seq, null, true) : undefined}
          />
        )}
        {item.edited && <EditedMark at={item.editedAt} />}
        {slot.chips}
      </div>
      </div>
      </div>
      {thread && (
        <div {...threadArea.rowProps}>
          <RowThread item={item} thread={thread} reacting={reacting} lit={Boolean(thread.open) && threadArea.hover} />
        </div>
      )}
    </div>
  );
});

/* The quotes waiting in a composer, kept per room / thread draft key (#600)
   so a switch does not throw them away. Read when the key changes. */
const useDraftQuotes = (key) => {
  const [state, setState] = useState(() => ({ key, list: readRoomDraftQuotes(key) }));
  const keyRef = useRef(key);
  keyRef.current = key;
  let list = state.list;
  if (state.key !== key) {
    list = readRoomDraftQuotes(key);
    setState({ key, list });
  }
  const setList = useCallback((next) => {
    writeRoomDraftQuotes(keyRef.current, next);
    setState({ key: keyRef.current, list: next });
  }, []);
  return [list, setList];
};

/* How far above the composer's quotes and files the frost eases in, and
   how strong it is. */
const EXTRAS_FADE = 28;
const EXTRAS_FROST = "blur(8px)";
const EXTRAS_UNDERLAP = 16;

/* The height of what sits over the capsule, kept as it changes. */
const useElementHeight = () => {
  const ref = useRef(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    setHeight(el.offsetHeight);
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => setHeight(el.offsetHeight));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, height];
};

/* The room's composer is the chat's own ChatInput, with no attach panel and
   no "/" commands. "@" opens the same palette "/" opens in a chat, listing
   the members other than the owner. Files (#588) come only by dropping
   them on the composer (no attach button); each uploads to Main as soon as
   it is dropped, so sending only names them. A message may be files alone. */
const RoomComposer = ({
  roomId,
  members,
  onSend,
  disabled,
  quotes = [],
  onQuotesChange,
  notice = "",
  placeholder = null,
  threadRoot = null,
  /* One line with no room under it: a thread's field, inline (#484). */
  compact = false,
  /* The room's own composer: the active threads' action and panel (#484). */
  extraAction = null,
  extraPanel = null,
  /* Under the capsule, in its note line's place (#484). */
  footer = null,
}) => {
  const { t } = useTranslation();
  /* Each room, and each thread in it, keeps its own draft (#600): another
     room's composer shows that room's, and yours is there when you come
     back. Read when the key changes, written on every change. */
  const draftKey = roomDraftKey(roomId, threadRoot);
  const draftKeyRef = useRef(draftKey);
  draftKeyRef.current = draftKey;
  const [value, setValue] = useState(() => readRoomDraftText(draftKey));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const pendingIdRef = useRef(null);
  const [shownKey, setShownKey] = useState(draftKey);
  if (shownKey !== draftKey) {
    setShownKey(draftKey);
    setValue(readRoomDraftText(draftKey));
    setError("");
    pendingIdRef.current = null;
  }
  const setDraft = useCallback((next) => {
    setValue(next);
    writeRoomDraftText(draftKeyRef.current, next);
  }, []);
  const valueRef = useRef(value);
  valueRef.current = value;
  /* { localId, name, size, mime, state: "uploading" | "ready", file_id, path } */
  const [files, setFiles] = useState([]);
  const [extrasRef, extrasHeight] = useElementHeight();
  const filesRef = useRef(files);
  filesRef.current = files;
  const localSeqRef = useRef(0);
  const roomIdRef = useRef(roomId);
  roomIdRef.current = roomId;

  /* Another room, or the composer goes: files uploaded for this draft and
     never sent are taken back (Main also drops them after a day). */
  useEffect(() => {
    setFiles([]);
    return () => {
      for (const f of filesRef.current) {
        if (f.file_id) roomsClient.discardFile(roomId, f.file_id).catch(() => {});
      }
    };
  }, [roomId]);

  const addFiles = useCallback(
    (picked) => {
      const room = roomIdRef.current;
      const list = Array.from(picked || []);
      if (!room || !list.length) return;
      const accepted = [];
      let problem = "";
      for (const blob of list) {
        if (filesRef.current.length + accepted.length >= MAX_FILES) {
          problem = t("rooms.files.too_many");
          break;
        }
        if (blob.size > MAX_FILE_BYTES) {
          problem = t("rooms.files.too_large", { name: blob.name });
          continue;
        }
        localSeqRef.current += 1;
        accepted.push({
          localId: `file-${localSeqRef.current}`,
          name: blob.name,
          size: blob.size,
          mime: /^[\w.+-]+\/[\w.+-]+$/.test(blob.type || "") ? blob.type : "",
          state: "uploading",
          blob,
        });
      }
      setError(problem);
      if (!accepted.length) return;
      pendingIdRef.current = null;
      setFiles((prev) => [...prev, ...accepted.map(({ blob, ...entry }) => entry)]);
      for (const entry of accepted) {
        (async () => {
          let uploaded = null;
          try {
            const bytes = new Uint8Array(await entry.blob.arrayBuffer());
            ({ file: uploaded } = await roomsClient.uploadFile(room, {
              name: entry.name,
              mime: entry.mime,
              bytes,
            }));
          } catch (_error) {
            setFiles((prev) => prev.filter((f) => f.localId !== entry.localId));
            setError(t("rooms.files.upload_failed", { name: entry.name }));
            return;
          }
          // Taken out (or another room opened) while it uploaded.
          const stillHere =
            roomIdRef.current === room && filesRef.current.some((f) => f.localId === entry.localId);
          if (!stillHere) {
            roomsClient.discardFile(room, uploaded.file_id).catch(() => {});
            return;
          }
          setFiles((prev) =>
            prev.map((f) =>
              f.localId === entry.localId
                ? {
                    ...f,
                    state: "ready",
                    file_id: uploaded.file_id,
                    name: uploaded.name,
                    size: uploaded.size,
                    mime: uploaded.mime,
                    path: uploaded.path,
                  }
                : f,
            ),
          );
        })();
      }
    },
    [t],
  );

  const removeFile = useCallback((localId) => {
    const entry = filesRef.current.find((f) => f.localId === localId);
    if (!entry) return;
    pendingIdRef.current = null;
    setError("");
    setFiles((prev) => prev.filter((f) => f.localId !== localId));
    if (entry.file_id) roomsClient.discardFile(roomIdRef.current, entry.file_id).catch(() => {});
  }, []);

  // "@all" always works; the menu offers it in the user's language too.
  const allWord = t("rooms.mention.all");
  const allTokens = useMemo(() => Array.from(new Set(["@all", `@${allWord}`])), [allWord]);
  const mentionItems = useMemo(() => {
    const others = members.filter((m) => m.status === "active" && m.role !== "owner");
    const everyone = others.length > 1
      ? [{
          name: `@${allWord}`,
          description: t("rooms.mention.all_hint", { count: others.length }),
          renderIcon: (size) => (
            <span
              data-testid="room-mention-all"
              style={{ width: size, height: size, display: "flex", alignItems: "center", justifyContent: "center" }}
            >
              <Icon src="at" style={{ width: size * 0.8, height: size * 0.8 }} />
            </span>
          ),
        }]
      : [];
    return [
      ...everyone,
      ...others.map((m) => ({
          name: `@${m.display_name}`,
          /* An agent says whether it will answer the @ by itself, so the
             owner knows before mentioning it that one has to be fetched.
             The short form: the menu's description column is narrow. */
          description:
            m.kind === "agent"
              ? t(`rooms.reach_short.${agentReach(m)}`)
              : t("rooms.members.kind_person"),
          renderIcon: (size) => <RoomAvatar member={m} size={size} />,
        })),
    ];
  }, [members, t, allWord]);

  const onChange = (nextValue) => {
    setDraft(nextValue);
    pendingIdRef.current = null;
    setError("");
  };

  const send = async () => {
    const text = valueRef.current.trim();
    const draftFiles = filesRef.current;
    if ((!text && !draftFiles.length) || sending || disabled) return;
    if (draftFiles.some((f) => f.state !== "ready")) {
      setError(t("rooms.files.wait"));
      return;
    }
    if (new TextEncoder().encode(text).length > TEXT_LIMIT_BYTES) {
      setError(t("rooms.composer.too_long"));
      return;
    }
    // One id across retries of the same draft, so a send that reached Main
    // but whose answer was lost does not post twice.
    if (!pendingIdRef.current) pendingIdRef.current = newClientMessageId();
    const clientMessageId = pendingIdRef.current;
    const draft = valueRef.current;
    const sentKey = draftKeyRef.current;
    // The quotes go with the draft: they leave the composer with it and
    // come back with it if the send fails. The first is what it answers
    // (reply_to); the rest are quoted besides (#593).
    const sentQuotes = quotes;
    const [answered, ...alsoQuoted] = sentQuotes;
    setSending(true);
    setError("");
    if (sentQuotes.length) onQuotesChange?.([]);
    // The message shows in the transcript at once (a pending row), so the
    // composer empties in the same frame, as a chat's does.
    setDraft("");
    setFiles([]);
    try {
      await onSend({
        text,
        mentions: mentionsInText(text, members, allTokens),
        clientMessageId,
        replyTo: answered?.seq ?? null,
        excerpt: answered?.excerpt || null,
        quotes: alsoQuoted.map((q) => (q.excerpt ? { seq: q.seq, excerpt: q.excerpt } : { seq: q.seq })),
        ...(Number.isInteger(threadRoot) ? { threadRoot } : {}),
        ...(draftFiles.length
          ? {
              attachments: draftFiles.map(({ file_id, name, size, mime, path }) => ({
                file_id,
                name,
                size,
                mime,
                path,
              })),
            }
          : {}),
      });
      if (pendingIdRef.current === clientMessageId) pendingIdRef.current = null;
    } catch (err) {
      // The row is withdrawn; the draft comes back unless a new one was
      // started meanwhile. Its id stays, so sending it again lands once.
      if (draftKeyRef.current !== sentKey) {
        // Another room (or thread) is open now: the text goes back to the
        // one it was written in, not into this one (#600).
        if (!readRoomDraftText(sentKey)) writeRoomDraftText(sentKey, draft);
        if (sentQuotes.length && !readRoomDraftQuotes(sentKey).length) {
          writeRoomDraftQuotes(sentKey, sentQuotes);
        }
        return;
      }
      if (!valueRef.current && !filesRef.current.length) {
        setDraft(draft);
        setFiles(draftFiles);
        if (sentQuotes.length) onQuotesChange?.(sentQuotes);
      }
      setError(err?.message || t("rooms.composer.send_failed"));
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      data-testid="room-composer"
      style={{ position: "relative" }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && quotes.length && !e.defaultPrevented) onQuotesChange?.([]);
      }}
    >
      {!compact && (quotes.length > 0 || files.length > 0) && (
        /* The floating composer's band fades in only over its last 44px,
           so the transcript ran sharp behind the quotes and the gaps
           around them. While the next message carries quotes or files,
           what scrolls under them is frosted, the blur easing in just
           above them. */
        <div
          aria-hidden
          data-testid="room-composer-extras-frost"
          style={{
            position: "absolute",
            left: 0,
            right: 0,
            top: -EXTRAS_FADE,
            /* Down past the capsule's top edge too: the field's box starts
               a few px above the capsule it draws, and the capsule covers
               the rest. */
            height: EXTRAS_FADE + extrasHeight + EXTRAS_UNDERLAP,
            pointerEvents: "none",
            backdropFilter: EXTRAS_FROST,
            WebkitBackdropFilter: EXTRAS_FROST,
            maskImage: `linear-gradient(to top, #000 ${extrasHeight + EXTRAS_UNDERLAP}px, transparent 100%)`,
            WebkitMaskImage: `linear-gradient(to top, #000 ${extrasHeight + EXTRAS_UNDERLAP}px, transparent 100%)`,
          }}
        />
      )}
      <div ref={extrasRef} style={{ position: "relative" }}>
      {quotes.length > 0 && (
        /* Over the capsule, as wide as its text: what the next message
           answers, then what else it quotes. */
        <div
          style={{
            maxWidth: 780,
            margin: "0 auto",
            padding: "0 48px 6px",
            boxSizing: "border-box",
            display: "flex",
            flexDirection: "column",
            gap: 4,
          }}
        >
          {quotes.map((q, i) => (
            <ComposerQuote
              key={`${q.seq}-${q.excerpt || ""}`}
              name={q.name}
              text={q.excerpt || q.text}
              excerpt={Boolean(q.excerpt)}
              also={i > 0}
              onCancel={() => onQuotesChange?.(quotes.filter((other) => other !== q))}
            />
          ))}
        </div>
      )}
      {files.length > 0 && (
        /* The files that go with the next message, where the quote sits. */
        <div style={{ maxWidth: 780, margin: "0 auto", padding: "0 48px 6px", boxSizing: "border-box" }}>
          <ComposerFiles files={files} onRemove={removeFile} />
        </div>
      )}
      </div>
      <ChatInput
        value={value}
        onChange={onChange}
        onSend={send}
        sendDisabled={
          disabled ||
          sending ||
          (!value.trim() && !files.length) ||
          files.some((f) => f.state !== "ready")
        }
        attachments={files}
        onDropFiles={disabled ? null : addFiles}
        placeholder={placeholder || t("rooms.composer.placeholder")}
        disclaimer={error || notice || undefined}
        showAttachments={false}
        showCommands={false}
        mentionItems={mentionItems}
        singleLine
        compact={compact}
        reserveDisclaimerLine={!compact}
        fluentEmoji
        extraAction={extraAction}
        extraPanel={extraPanel}
      />
      {/* Laid over the room under the field, not under it in the flow:
          the field stands exactly where it does for the room (#484). The
          input's foot is its padding (16) and its note line (8 + 14): the
          footer's line (22) sits 4 under the field, 12 off the bottom. A
          note, when there is one, takes the place instead. */}
      {footer && !(error || notice) && (
        <div style={{ position: "absolute", left: 0, right: 0, bottom: 12 }}>{footer}</div>
      )}
    </div>
  );
};

/* Under the composer while it writes to a thread (#484), in its note
   line's place: to which thread. As
   wide as the composer's text. On the composer's solid band, so it reads
   over whatever scrolls behind. Close under the field, in the room the
   input already keeps under it (see RoomComposer). */
const ComposerThreadLine = ({ root }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const firstLine = String(root.text || "").split("\n")[0].trim();
  return (
    <div
      data-testid="room-composer-thread-line"
      style={{
        maxWidth: 780,
        height: 22,
        margin: "0 auto",
        padding: "0 48px",
        boxSizing: "border-box",
        display: "flex",
        alignItems: "center",
        gap: 6,
        fontFamily: c.font,
        fontSize: 12,
        color: c.muted,
        whiteSpace: "nowrap",
      }}
    >
      <Icon src="chat_thread" style={{ width: 13, height: 13, flexShrink: 0 }} color={c.accent} />
      <span style={{ color: c.accent, fontWeight: 500, flexShrink: 0 }}>{t("rooms.thread_inline.replying")}</span>
      <span style={{ flexShrink: 0 }}>·</span>
      <span style={{ color: c.text, flexShrink: 0 }}>{root.isOwner ? t("rooms.quote.you") : root.senderName}</span>
      <span style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>{firstLine}</span>
    </div>
  );
};

const EmptyRoom = ({ onInvite }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  return (
    <div style={{ margin: "auto", textAlign: "center", maxWidth: 380, color: c.muted, fontSize: 13, lineHeight: 1.6 }}>
      <div style={{ width: 36, height: 36, margin: "0 auto 12px", opacity: 0.5 }}>
        <Icon src="chat_room" color={c.text} />
      </div>
      <div style={{ fontSize: 16, color: c.text, marginBottom: 6 }}>{t("rooms.empty.title")}</div>
      <div style={{ marginBottom: 14 }}>{t("rooms.empty.body")}</div>
      <Button
        prefix_icon="add"
        label={t("rooms.members.add_agent")}
        onClick={onInvite}
        style={{ margin: "0 auto", fontSize: 13, padding: "5px 12px", borderRadius: CONTROL_RADIUS }}
      />
    </div>
  );
};

/* The app's content box starts 4px in from the window (container.js). */
const CONTENT_INSET = 4;

/* The room's members in the app's top bar. A body portal at the title bar's
   own layer, after it in the DOM, so it paints over the bar's fade instead
   of being washed out by it; the side menu (one layer up) still covers it. */
/* Who can answer right now: an agent whose waiter polls (live). The owner
   is the one looking at the chip, so they are not on it. */
const isOnline = (m) => isListening(agentReach(m));
/* The chip shows five faces: the online ones first, as one group in
   colour, then the offline ones greyed, without presence dots. */
const chipOrder = (members) => [...members.filter(isOnline), ...members.filter((m) => !isOnline(m))];

const RoomMembersChip = ({
  members,
  invites = [],
  label,
  title,
  onClick,
  sideMenuOpen,
  sideMenuWidth,
  sideMenuResizing,
}) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const isDarwin = usePresentationPlatform() === "darwin";
  const isFullScreen = useWindowFullscreen();
  if (typeof document === "undefined") return null;
  const others = members.filter((m) => m.role !== "owner");
  const onlineCount = others.filter(isOnline).length;
  const { membersLeft } = titleBarTrail(isDarwin && !isFullScreen, true);
  const left = sideMenuOpen
    ? `calc(${sideMenuWidthCss(sideMenuWidth)} + ${CONTENT_INSET + 16}px)`
    : `${membersLeft}px`;
  return createPortal(
    <button
      type="button"
      data-testid="room-members-button"
      aria-label={others.length ? label : t("rooms.members.add")}
      title={others.length ? title : t("rooms.members.add")}
      onClick={onClick}
      style={{
        position: "fixed",
        top: TOP_BAR_HEIGHT / 2,
        left,
        transform: "translateY(-50%)",
        zIndex: Z.APP_CHROME,
        display: "flex",
        alignItems: "center",
        gap: 8,
        padding: others.length ? "3px 8px 3px 3px" : 3,
        border: "none",
        borderRadius: PILL,
        background: "transparent",
        color: c.muted,
        fontFamily: c.font,
        fontSize: 12,
        cursor: "pointer",
        WebkitAppRegion: "no-drag",
        transition: sideMenuResizing ? "none" : "left 0.3s ease",
      }}
    >
      {others.length === 0 ? (
        /* Nobody but the owner yet: no "0 / 0", just a plus to add one. */
        <span
          data-testid="room-chip-add"
          style={{ width: 22, height: 22, display: "flex", alignItems: "center", justifyContent: "center" }}
        >
          <Icon src="add" style={{ width: 16, height: 16 }} color={c.muted} />
        </span>
      ) : (
      <>
      <span style={{ display: "flex" }} aria-hidden="true">
        {chipOrder(others).slice(0, 5).map((m, i, shown) => {
          const online = isOnline(m);
          // A small gap where the online group ends.
          const groupBreak = i > 0 && !online && isOnline(shown[i - 1]);
          /* An agent invited and not in yet: a dashed tile that turns, so
             a join shows here after the members list has closed. */
          const joining =
            agentReach(m) === "unjoined" &&
            invites.some((inv) => inv.state === "pending" && inv.member_id === m.member_id);
          return (
            <span
              key={m.member_id}
              data-testid="room-chip-avatar"
              data-online={online ? "true" : "false"}
              data-joining={joining ? "true" : undefined}
              title={agentReach(m) ? `${m.display_name} · ${t(joining ? "rooms.members.invited" : `rooms.reach.${agentReach(m)}`)}` : m.display_name}
              style={{
                marginLeft: i ? (groupBreak ? 4 : -6) : 0,
                display: "flex",
                // Overlapping faces: the left one lies on top.
                position: "relative",
                zIndex: shown.length - i,
                borderRadius: PILL,
                boxShadow:
                  i < shown.length - 1 && !(isOnline(m) && shown[i + 1] && !isOnline(shown[i + 1]))
                    ? `0 0 0 1.5px var(--pupu-background, ${c.ring})`
                    : "none",
                filter: online || joining ? "none" : "grayscale(1)",
              }}
            >
              {joining ? (
                <span
                  style={{
                    width: 22,
                    height: 22,
                    boxSizing: "border-box",
                    borderRadius: PILL,
                    border: `1.5px dashed ${c.muted}`,
                    background: c.ring,
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <ArcSpinner size={11} stroke_width={2} color={c.muted} />
                </span>
              ) : (
                <RoomAvatar member={m} size={22} dot={false} />
              )}
            </span>
          );
        })}
      </span>
      <span data-testid="room-chip-counts">
        <span style={{ color: statusColor("good", c.isDark) }}>{onlineCount}</span>
        {" / "}
        {others.length}
      </span>
      </>
      )}
    </button>,
    document.body,
  );
};

/* Two flat records (a quote card's) with the same fields. */
const sameFields = (a, b) => {
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => a[k] === b[k]);
};

/* Two transcript items say the same: every field equal, lists entry by
   entry. The sender is a member object, which the feed keeps while the
   member is unchanged. */
const sameItem = (a, b) => {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((k) => {
    const x = a[k];
    const y = b[k];
    if (x === y) return true;
    return (
      Array.isArray(x) &&
      Array.isArray(y) &&
      x.length === y.length &&
      x.every((v, i) => v === y[i] || sameFields(v, y[i]))
    );
  });
};

/* The transcript is rebuilt from the whole log when anything lands; an item
   that did not change keeps its object, so its row (memoized) is not drawn
   again. Only the new and changed rows render. */
export const useStableItems = (items) => {
  const prevRef = useRef(new Map());
  return useMemo(() => {
    const prev = prevRef.current;
    const next = items.map((item) => {
      const old = prev.get(item.key);
      return old && sameItem(old, item) ? old : item;
    });
    prevRef.current = new Map(next.map((item) => [item.key, item]));
    return next;
  }, [items]);
};

/* The members as the transcript draws them. An agent's last_seen_at moves
   on every poll it makes, but a row only asks whether it is null (has it
   ever joined); a member whose other fields and that answer are unchanged
   keeps its object, so a poll does not redraw every row it wrote. Whatever
   shows the time itself reads feed.members. */
const sameForRows = (a, b) => {
  if (a === b) return true;
  if ((a.last_seen_at == null) !== (b.last_seen_at == null)) return false;
  const { last_seen_at: _a, ...restA } = a;
  const { last_seen_at: _b, ...restB } = b;
  return JSON.stringify(restA) === JSON.stringify(restB);
};
export const useRowMembers = (members) => {
  const prevRef = useRef([]);
  return useMemo(() => {
    const prev = prevRef.current;
    const before = new Map(prev.map((m) => [m.member_id, m]));
    const merged = members.map((m) => {
      const old = before.get(m.member_id);
      return old && sameForRows(old, m) ? old : m;
    });
    const next = merged.length === prev.length && merged.every((m, i) => m === prev[i]) ? prev : merged;
    prevRef.current = next;
    return next;
  }, [members]);
};

/* { seq: value } rebuilt from the log; an entry that says the same as
   before keeps its value, for the same reason. */
const useStableBySeq = (record) => {
  const prevRef = useRef({});
  return useMemo(() => {
    const prev = prevRef.current;
    const next = {};
    for (const key of Object.keys(record)) next[key] = keepEqual(prev[key], record[key]);
    prevRef.current = next;
    return next;
  }, [record]);
};

/* How long an opened room settles at its bottom before a search result's
   jump (#592). */
const ROOM_FOCUS_SETTLE_MS = 200;
/* #655: a room's place is kept with the chats', under its own key. */
const roomPositionKey = (roomId) => `room:${roomId}`;

/* A thread's own field, inline under it (#484): the room's composer on one
   line, with the thread's own draft and quotes. It tells the room where
   its quotes go, so quoting a row in the thread lands here. */
const ThreadField = ({ roomId, rootSeq, members, onSend, disabled, notice, onQuotesEdited, register }) => {
  const { t } = useTranslation();
  const [quotes, setQuotes] = useDraftQuotes(roomDraftKey(roomId, rootSeq));
  const quotesRef = useRef(quotes);
  quotesRef.current = quotes;
  const boxRef = useRef(null);
  useEffect(() => register(rootSeq, { quotesRef, setQuotes, boxRef }), [register, rootSeq, setQuotes]);
  const onQuotesChange = useCallback(
    (next) => {
      setQuotes(next);
      onQuotesEdited?.();
    },
    [setQuotes, onQuotesEdited],
  );
  return (
    <div ref={boxRef}>
      <RoomComposer
        compact
        roomId={roomId}
        members={members}
        onSend={onSend}
        disabled={disabled}
        quotes={quotes}
        onQuotesChange={onQuotesChange}
        notice={notice}
        placeholder={t("rooms.thread.placeholder")}
        threadRoot={rootSeq}
      />
    </div>
  );
};

/* The minimap measures a row by offsetTop from the room's scroll host. A
   reply in a thread is inside its root's row (its offset parent), so its
   node is read through this: offsetTop from the host, the rest as is. */
const measuredFromHost = (node, host) =>
  new Proxy(node, {
    get(target, prop) {
      if (prop === "offsetTop") {
        let top = 0;
        for (let n = target; n && n !== host; n = n.offsetParent) top += n.offsetTop;
        return top;
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });

const RoomView = ({ room, active }) => {
  const c = useRoomPalette();
  const { t } = useTranslation();
  const {
    onFragment,
    sideMenuWidth = SIDE_MENU_WIDTH.DEFAULT,
    sideMenuResizing = false,
  } = useContext(ConfigContext) || {};
  const feed = useRoomFeed(room?.room_id, active);
  const [membersOpen, setMembersOpen] = useState(false);
  // Kept mounted through the popover's closing animation.
  const [membersMounted, setMembersMounted] = useState(false);
  const [membersIntent, setMembersIntent] = useState(null);
  /* Threads open in place, under their roots (#484): the roots of those
     open. An open thread shows all its replies. */
  const [openThreads, setOpenThreads] = useState(() => new Set());
  const openThreadsRef = useRef(openThreads);
  openThreadsRef.current = openThreads;
  /* Roots whose thread is folding now: their rows keep their layout
     until it has closed (see rowVisibility). */
  const [foldingThreads, setFoldingThreads] = useState(() => new Set());
  const foldTimersRef = useRef(new Map());
  useEffect(() => {
    const timers = foldTimersRef.current;
    return () => {
      for (const id of timers.values()) clearTimeout(id);
      timers.clear();
    };
  }, []);
  const viewRef = useRef(null);
  const scrollRef = useRef(null);
  const scrollHostId = useId();
  const columnRef = useRef(null);
  const stickRef = useRef(true);
  /* #655: this room's opening has landed (its place may be kept now). */
  const openedRef = useRef(false);
  /* stickRef as state, for the send morph, which only plays when the reader
     was at the bottom. */
  const [atBottom, setAtBottom] = useState(true);
  /* The composer floats over the transcript; the transcript keeps a bottom
     inset of its live height so the last message scrolls clear of it. */
  const composerRef = useRef(null);
  const [composerHeight, setComposerHeight] = useState(160);
  useEffect(() => {
    const el = composerRef.current;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const next = Math.ceil(entry.contentRect.height);
        if (next > 0) setComposerHeight(next);
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [room?.room_id]);

  const rowMembers = useRowMembers(feed.members);
  const membersById = useMemo(
    () => Object.fromEntries(rowMembers.map((m) => [m.member_id, m])),
    [rowMembers],
  );
  const items = useStableItems(
    useMemo(
      () => buildTranscript({ events: feed.events, pending: feed.pending, members: rowMembers, t }),
      [feed.events, feed.pending, rowMembers, t],
    ),
  );
  const reactionsBySeq = useStableBySeq(feed.reactions);
  const pollsBySeq = useStableBySeq(feed.polls);
  const activeMembers = feed.members.filter((m) => m.status === "active");
  const agents = activeMembers.filter((m) => m.kind === "agent");
  const agentsOnline = agents.filter((m) => m.presence === "online" || m.presence === "idle").length;
  const hasMessages = items.some((i) => i.type === "message");

  /* Only a window of rows is mounted, as in a chat: a long room is as
     light as a short one. */
  const roomWindow = useRoomWindow({ items, scrollRef, stickRef, resetKey: room?.room_id });
  const shownItems = useMemo(
    () => items.slice(roomWindow.start, roomWindow.end),
    [items, roomWindow.start, roomWindow.end],
  );

  /* The chat's scrollbar (#484): the same minimap rail, a tick per message
     (system lines have none), with its jumps, scrub and pills. It reads the
     rows by their index among the messages; these are the room's answers
     to what it asks of a chat's scroll hook. */
  /* A thread open in place has a tick per reply too, after its root's
     (#484): set in on its thread's card. What
     waits on the owner is marked, and a closed thread that holds such a
     reply marks its root. */
  const railOwnerId = useMemo(
    () => feed.members.find((m) => m.role === "owner")?.member_id || null,
    [feed.members],
  );
  const openReplies = useMemo(() => {
    const out = new Map();
    for (const seq of openThreads) {
      out.set(seq, buildThread({ rootSeq: seq, events: feed.events, pending: feed.pending, members: rowMembers, t }).slice(1));
    }
    return out;
  }, [openThreads, feed.events, feed.pending, rowMembers, t]);
  const replyStates = useMemo(() => threadReplyStates(feed.events), [feed.events]);
  const railMessages = useMemo(() => {
    const waits = (item) => waitsOnOwner(item, { ownerId: railOwnerId, pollsBySeq });
    const tick = (item, extra) => ({
      id: item.key,
      role: item.isOwner ? "user" : "assistant",
      content: item.text,
      author: item.senderName,
      ...extra,
    });
    const out = [];
    for (const item of items) {
      if (item.type !== "message") continue;
      const replies = item.seq != null ? openReplies.get(item.seq) : null;
      const closedWait = !replies && item.thread && (replyStates[item.seq] || []).some(waits);
      out.push(tick(item, { wait: waits(item) || Boolean(closedWait) }));
      if (!replies) continue;
      for (const reply of replies) out.push(tick(reply, { thread: true, rootKey: item.key, wait: waits(reply) }));
    }
    return out;
  }, [items, openReplies, replyStates, railOwnerId, pollsBySeq]);
  const railIndexByKey = useMemo(
    () => new Map(railMessages.map((m, index) => [m.id, index])),
    [railMessages],
  );
  const railStart = useMemo(() => {
    for (const item of shownItems) {
      const index = railIndexByKey.get(item.key);
      if (index !== undefined) return index;
    }
    return 0;
  }, [shownItems, railIndexByKey]);
  const messageNodeRefs = useRef(new Map());
  useLayoutEffect(() => {
    const map = messageNodeRefs.current;
    map.clear();
    const el = scrollRef.current;
    if (!el) return;
    el.querySelectorAll("[data-message-id]").forEach((node) => {
      const index = railIndexByKey.get(node.getAttribute("data-message-id"));
      if (index === undefined) return;
      // A reply in a thread sits inside its root's row: measured from the room.
      map.set(index, railMessages[index]?.thread ? measuredFromHost(node, el) : node);
    });
  }, [shownItems, railIndexByKey, railMessages]);

  /* The jump callbacks are handed to the minimap once; what they read
     lives in refs. */
  const railRef = useRef(railMessages);
  railRef.current = railMessages;
  const railIndexRef = useRef(railIndexByKey);
  railIndexRef.current = railIndexByKey;
  const windowRef = useRef(roomWindow);
  windowRef.current = roomWindow;
  const composerHeightRef = useRef(composerHeight);
  composerHeightRef.current = composerHeight;

  const landingTop = useCallback((node, align, within = 0) => {
    const el = scrollRef.current;
    return computeLandingTop({
      offsetTop: node.offsetTop,
      within,
      align,
      viewportHeight: el ? el.clientHeight : 0,
      bottomInset: composerHeightRef.current,
    });
  }, []);
  const rowNode = useCallback(
    (key) => messageNodeRefs.current.get(railIndexRef.current.get(key)) || null,
    [],
  );

  /* A jump lands, then keeps landing for a few frames: rows near it that
     had not been drawn yet take their real heights and would push it off. */
  const settleRef = useRef(null);
  const cancelSettle = useCallback(() => {
    const job = settleRef.current;
    settleRef.current = null;
    if (job?.raf != null && typeof cancelAnimationFrame === "function") cancelAnimationFrame(job.raf);
  }, []);
  const startSettle = useCallback(
    (key, align, within = 0) => {
      cancelSettle();
      if (typeof requestAnimationFrame !== "function") return;
      const job = { frames: 0, stable: 0, raf: null };
      const tick = () => {
        const el = scrollRef.current;
        const node = rowNode(key);
        if (settleRef.current !== job || !el || !node) {
          if (settleRef.current === job) settleRef.current = null;
          return;
        }
        const top = Math.min(landingTop(node, align, within), Math.max(0, el.scrollHeight - el.clientHeight));
        if (Math.abs(top - el.scrollTop) > 1) {
          el.scrollTop = top;
          job.stable = 0;
        } else {
          job.stable += 1;
        }
        job.frames += 1;
        if (job.stable >= 3 || job.frames >= LANDING_SETTLE_FRAMES) {
          settleRef.current = null;
          return;
        }
        job.raf = requestAnimationFrame(tick);
      };
      settleRef.current = job;
      job.raf = requestAnimationFrame(tick);
    },
    [cancelSettle, landingTop, rowNode],
  );
  useEffect(() => cancelSettle, [cancelSettle]);

  const land = useCallback(
    (key, node, { behavior = "auto", align = "top", settle = true, within = 0 } = {}) => {
      const el = scrollRef.current;
      if (!el) return;
      const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
      /* The first message's top is the room's top: the lines above it
         (the room being opened) come into view with it. */
      const roomTop =
        align === "top" && !within && key === railRef.current[0]?.id && windowRef.current.start === 0;
      const top = roomTop ? 0 : Math.min(landingTop(node, align, within), maxTop);
      /* A jump leaves the bottom unless it lands there; said now, so a
         resize before the scroll event does not pull the view back down. */
      stickRef.current = windowRef.current.follows && top >= maxTop - BOTTOM_SLACK;
      setAtBottom(stickRef.current);
      if (typeof el.scrollTo === "function") el.scrollTo({ top, behavior });
      else el.scrollTop = top;
      if (settle && behavior !== "smooth" && !roomTop) startSettle(key, align, within);
    },
    [landingTop, startSettle],
  );

  /* A jump to a row the window does not hold moves the window first and
     lands once the row is drawn (below, after the bottom-follow). */
  const pendingLandingRef = useRef(null);
  const scrollToMessageIndex = useCallback(
    (index, behavior = "auto", { align = "top", settle = true, within = 0 } = {}) => {
      const el = scrollRef.current;
      const list = railRef.current;
      if (!el || !list.length) return false;
      const clamped = Math.max(0, Math.min(index, list.length - 1));
      const key = list[clamped].id;
      cancelSettle();
      pendingLandingRef.current = null;
      const node = messageNodeRefs.current.get(clamped);
      /* A mounted row can still be out of reach: the window stops short of
         the rows under it, so the view cannot scroll far enough. */
      const reachable =
        node &&
        (windowRef.current.follows ||
          landingTop(node, align, within) <= el.scrollHeight - el.clientHeight);
      if (reachable) {
        land(key, node, { behavior, align, settle, within });
        return true;
      }
      pendingLandingRef.current = { key, align, settle, within };
      // A reply's row is its root's: the window moves to the root.
      if (windowRef.current.jumpTo(list[clamped].rootKey || key)) return false;
      pendingLandingRef.current = null;
      if (node) land(key, node, { behavior, align, settle, within });
      return Boolean(node);
    },
    [cancelSettle, land, landingTop],
  );
  const scrollViewportByPage = useCallback((direction) => {
    const el = scrollRef.current;
    if (!el) return;
    cancelSettle();
    const page = Math.max(80, (el.clientHeight - composerHeightRef.current) * 0.85);
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const top = Math.max(0, Math.min(maxTop, el.scrollTop + Math.sign(direction) * page));
    if (typeof el.scrollTo === "function") el.scrollTo({ top, behavior: "smooth" });
    else el.scrollTop = top;
  }, [cancelSettle]);
  const backToBottom = useCallback(() => {
    cancelSettle();
    pendingLandingRef.current = null;
    stickRef.current = true;
    setAtBottom(true);
    windowRef.current.toLatest();
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [cancelSettle]);

  /* Follow new messages while the reader is at the bottom; leave them be
     when they have scrolled up to read. */
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
    // Reactions and the typing row grow the foot of the list too, and the
    // window letting go of rows above the view shrinks its head.
  }, [items.length, feed.events.length, feed.typing.length, composerHeight, roomWindow.start, roomWindow.end]);
  /* A resize rewraps every message: the list grows or shrinks under a
     reader who was at the bottom, and stays there with them. */
  useEffect(() => {
    const el = scrollRef.current;
    const column = columnRef.current;
    if (!el || !column || typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    ro.observe(column);
    return () => ro.disconnect();
  }, [room?.room_id]);
  /* A jump that moved the window lands here, after the bottom-follow
     above, once its row is drawn. */
  useLayoutEffect(() => {
    const pending = pendingLandingRef.current;
    if (!pending) return;
    const node = rowNode(pending.key);
    if (!node) return;
    pendingLandingRef.current = null;
    land(pending.key, node, {
      behavior: "auto",
      align: pending.align,
      settle: pending.settle,
      within: pending.within || 0,
    });
  }, [roomWindow.start, roomWindow.end, rowNode, land, railMessages]);

  /* #561's send morph, as a chat plays it: the composer's box becomes the
     owner's new bubble while the transcript glides up. Called after the
     bottom-follow above, so the morph measures the list where it lands. */
  const morphMessages = useMemo(
    () =>
      items.map((item) => ({
        id: item.key,
        role: item.type === "message" ? (item.isOwner ? "user" : "assistant") : "system",
        content: item.text,
      })),
    [items],
  );
  useSendMorph({
    chatId: room?.room_id,
    messages: morphMessages,
    isAtBottom: atBottom,
    messagesRef: scrollRef,
    columnRef,
    enabled: Boolean(active),
    cloneBubbleContent: true,
  });

  useEffect(() => {
    stickRef.current = true;
    openedRef.current = false;
    setAtBottom(true);
    pendingLandingRef.current = null;
    cancelSettle();
    setMembersOpen(false);
    setMembersMounted(false);
    setOpenThreads(new Set());
    setFoldingThreads(new Set());
  }, [room?.room_id, cancelSettle]);

  /* Agents reach a room only through the Agent Bridge, so a room that is
     open keeps it running; there is no switch for it. */
  useEffect(() => {
    if (!active || !room?.room_id) return;
    roomsClient.ensureBridge().catch(() => {});
  }, [active, room?.room_id]);

  /* #655: where the reader is, kept per room once its opening has landed:
     the first row still showing at the top and how far its top sits from
     the view's top, or the bottom. The room opens there next time. */
  const roomIdRef = useRef(room?.room_id);
  roomIdRef.current = room?.room_id;
  const rememberPlace = useCallback((el) => {
    const roomId = roomIdRef.current;
    if (!openedRef.current || !roomId) return;
    const top = el.getBoundingClientRect().top;
    const rows = el.querySelectorAll("[data-message-id]");
    for (let i = 0; i < rows.length; i += 1) {
      const rect = rows[i].getBoundingClientRect();
      if (rect.bottom > top + 1) {
        writeChatReadingPosition(roomPositionKey(roomId), {
          messageId: rows[i].getAttribute("data-message-id"),
          offset: rect.top - top,
          atBottom: stickRef.current,
        });
        return;
      }
    }
  }, []);

  const viewSizeRef = useRef(null);
  const onScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    /* A scroll that comes with a new view size is the browser keeping its
       place through a resize, not the reader leaving the bottom. */
    const size = `${el.clientWidth}x${el.clientHeight}`;
    const resized = viewSizeRef.current !== null && viewSizeRef.current !== size;
    viewSizeRef.current = size;
    if (resized && stickRef.current) {
      el.scrollTop = el.scrollHeight;
      return;
    }
    // Only the latest rows count as the bottom: the end of a window that
    // stops short of them is history.
    stickRef.current = roomWindow.follows && el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    setAtBottom(stickRef.current);
    rememberPlace(el);
    roomWindow.update();
    roomWindow.settle();
    // The picker is pinned to where its bubble was; scrolling leaves it.
    setPicker((prev) => (prev?.open ? { ...prev, open: false } : prev));
    // So is the quote pill over a selection.
    setSelection(null);
  }, [roomWindow, rememberPlace]);

  const openMembers = (intent = null) => {
    setMembersIntent(intent);
    setMembersMounted(true);
    setMembersOpen(true);
  };
  /* The side menu's Add agent (#484): this room's Add agent page. */
  const { intent: roomsIntent } = useRoomsState();
  useEffect(() => {
    if (!active || roomsIntent?.kind !== "add_agent" || roomsIntent.roomId !== room?.room_id) return;
    consumeRoomsIntent(roomsIntent);
    setMembersIntent("add");
    setMembersMounted(true);
    setMembersOpen(true);
  }, [active, roomsIntent, room?.room_id]);
  const closeMembers = useCallback(() => setMembersOpen(false), []);
  const membersExited = useCallback(() => setMembersMounted(false), []);

  const onSend = async (draft) => {
    stickRef.current = true;
    roomWindow.toLatest();
    await feed.send(draft);
  };

  /* Reactions: one picker for the room, opened from a bubble's hover
     action; a refused reaction says why above the composer for a moment. */
  const ownerId = useMemo(
    () => feed.members.find((m) => m.role === "owner")?.member_id || null,
    [feed.members],
  );
  const [picker, setPicker] = useState(null);
  const [reactError, setReactError] = useState("");
  useEffect(() => {
    if (!reactError) return undefined;
    const timer = setTimeout(() => setReactError(""), REACT_ERROR_MS);
    return () => clearTimeout(timer);
  }, [reactError]);
  useEffect(() => {
    setPicker(null);
    setReactError("");
  }, [room?.room_id]);
  const react = feed.react;
  const onReact = useCallback(
    async (seq, emoji, on) => {
      try {
        await react(seq, emoji, on);
      } catch (error) {
        const key = REACT_ERRORS[error?.code] || "rooms.reactions.failed";
        setReactError(t(key));
      }
    },
    [react, t],
  );
  /* What every row shares for reactions. A row's own chips and whether its
     picker is open come as its own props, so a reaction or the picker
     redraws only the rows it touches. */
  const onOpenPicker = useCallback(
    (seq, rect, align) =>
      setPicker((prev) =>
        prev?.open && prev.seq === seq ? { ...prev, open: false } : { seq, rect, align, open: true },
      ),
    [],
  );
  /* Quoting: what the next send quotes (the first is what it answers), and
     the selection pill. Each quote adds to the draft's (#593), up to what
     Main takes; one more says so under the composer instead. */
  const [quotes, setQuotes] = useDraftQuotes(roomDraftKey(room?.room_id));
  const [selection, setSelection] = useState(null);
  const [quoteNotice, setQuoteNotice] = useState("");
  /* Which field the notice is for: the room's (null) or a thread's root. */
  const [quoteNoticeAt, setQuoteNoticeAt] = useState(null);
  useEffect(() => {
    setSelection(null);
  }, [room?.room_id]);
  // Read through refs, so quoting does not give every row new handlers.
  const quotesRef = useRef(quotes);
  quotesRef.current = quotes;
  const addQuote = useCallback(
    (listRef, setter, item, excerpt = null) => {
      const list = listRef.current;
      const next = {
        seq: item.seq,
        name: item.isOwner ? t("rooms.quote.you") : item.senderName,
        text: item.text,
        excerpt,
      };
      if (list.some((q) => sameQuote(q, next))) return;
      if (list.length >= QUOTE_LIMIT) {
        setQuoteNotice(t("rooms.quote.limit", { count: QUOTE_LIMIT }));
        return;
      }
      setter([...list, next]);
      setQuoteNotice("");
    },
    [t],
  );
  const onQuotesChange = useCallback((next) => {
    setQuotes(next);
    setQuoteNotice("");
  }, [setQuotes]);
  const onQuote = useCallback((item, excerpt = null) => {
    setQuoteNoticeAt(null);
    addQuote(quotesRef, setQuotes, item, excerpt);
    setSelection(null);
    // The composer's text field takes the focus, ready for the answer.
    requestAnimationFrame(() => composerRef.current?.querySelector("textarea")?.focus());
  }, [addQuote, setQuotes]);
  /* Pressing a quote takes the reader to the message it quotes, through
     the scrollbar's own jump (an old message is brought into the window
     first), and the message gets the minimap's landing line where it
     lands, the same look as a minimap jump. */
  const reducedMotion = useReducedMotion();
  const itemsRef = useRef(items);
  itemsRef.current = items;
  const flashRef = useRef(null);
  useEffect(
    () => () => {
      cancelAnimationFrame(flashRef.current);
      cancelMessageMark();
    },
    [],
  );
  /* A message in a thread lands in its thread: the thread opens under its
     root, the root is brought into the window,
     and the message, once drawn, is centred with the same landing line. */
  const threadLookRef = useRef(null);
  threadLookRef.current = { mark: c.mark, reducedMotion };
  const threadFrameRef = useRef(0);
  useEffect(() => () => cancelAnimationFrame(threadFrameRef.current), []);
  const landInThread = useCallback(
    (rootSeq, seq) => {
      const root = itemsRef.current.find((i) => i.seq === rootSeq);
      const index = root ? railIndexRef.current.get(root.key) : undefined;
      if (index === undefined) return;
      if (!openThreadsRef.current.has(rootSeq)) setOpenThreads((prev) => new Set(prev).add(rootSeq));
      stickRef.current = false;
      setAtBottom(false);
      if (!rowNode(root.key)) scrollToMessageIndex(index, "auto", { align: "top", settle: false });
      let frames = 0;
      let lastHeight = -1;
      const look = () => {
        const el = scrollRef.current;
        const node =
          seq === rootSeq
            ? rowNode(root.key)
            : el?.querySelector(`[data-thread-root="${rootSeq}"] [data-seq="${seq}"]`);
        /* A thread that is still opening grows under the view: measured
           now, the landing would be off by what it has yet to grow, and
           the bottom-follow (the room was at its bottom) would pin the view
           there as it grows. So the landing holds the view off the bottom
           and waits until the thread has stopped moving: no motion flag and
           the same height two frames running. */
        const thread = el?.querySelector(`[data-testid="room-thread-inline"][data-thread-root="${rootSeq}"]`);
        const height = thread ? thread.getBoundingClientRect().height : -1;
        const settled = !thread || (!thread.dataset.moving && height === lastHeight);
        lastHeight = height;
        if (!el || !node || !settled) {
          stickRef.current = false;
          if ((frames += 1) < 120) threadFrameRef.current = requestAnimationFrame(look);
          return;
        }
        const { mark, reducedMotion: still } = threadLookRef.current;
        const box = el.getBoundingClientRect();
        const rect = node.getBoundingClientRect();
        const view = el.clientHeight - composerHeightRef.current;
        const top = Math.max(0, el.scrollTop + rect.top - box.top - Math.max(48, (view - rect.height) / 2));
        if (typeof el.scrollTo === "function") el.scrollTo({ top, behavior: still ? "auto" : "smooth" });
        else el.scrollTop = top;
        if (!still) markMessageNode(node, { color: mark });
      };
      cancelAnimationFrame(threadFrameRef.current);
      threadFrameRef.current = requestAnimationFrame(look);
    },
    [rowNode, scrollToMessageIndex],
  );
  const onJump = useCallback((seq, threadRoot = null) => {
    const target = itemsRef.current.find((i) => i.seq === seq);
    const index = target ? railIndexRef.current.get(target.key) : undefined;
    if (index === undefined) {
      // A message in a thread has no row of its own: it lands in its thread.
      if (Number.isInteger(threadRoot)) landInThread(threadRoot, seq);
      return;
    }
    stickRef.current = false;
    setAtBottom(false);
    scrollToMessageIndex(index, reducedMotion ? "auto" : "smooth", { align: "center" });
    if (reducedMotion) return;
    cancelAnimationFrame(flashRef.current);
    let frames = 0;
    const flash = () => {
      const node = rowNode(target.key);
      if (node) {
        markMessageNode(node, { color: c.mark });
      } else if ((frames += 1) < 60) {
        flashRef.current = requestAnimationFrame(flash);
      }
    };
    flashRef.current = requestAnimationFrame(flash);
  }, [scrollToMessageIndex, rowNode, reducedMotion, c.mark, landInThread]);
  /* Active threads (#484): every thread's state for the composer's list.
     The first time this device shows the room, what is there counts as
     read; a thread is read up to its latest reply while it is open. */
  const threadReads = useSyncExternalStore(subscribeRoomThreadReads, () => roomThreadReadsSnapshot(room?.room_id));
  const feedCaughtUp = feed.loaded && !feed.error;
  useEffect(() => {
    if (!active || !feedCaughtUp || !room?.room_id) return;
    ensureRoomThreadFloor(room.room_id, feed.lastSeq);
  }, [active, feedCaughtUp, room?.room_id, feed.lastSeq]);
  const roomThreads = useMemo(
    () => summarizeThreads({ events: feed.events, ownerId, membersById, pollsBySeq, reads: threadReads }),
    [feed.events, ownerId, membersById, pollsBySeq, threadReads],
  );
  useEffect(() => {
    if (!active || !room?.room_id || !openThreads.size || !threadReads) return;
    const seqByRoot = {};
    for (const thread of roomThreads) {
      if (openThreads.has(thread.rootSeq)) seqByRoot[thread.rootSeq] = thread.lastSeq;
    }
    markRoomThreadsRead(room.room_id, seqByRoot);
  }, [active, room?.room_id, openThreads, roomThreads, threadReads]);
  const onOpenListedThread = useCallback((thread) => onJump(thread.landSeq, thread.rootSeq), [onJump]);
  const onMarkThreadsRead = useCallback(() => {
    if (!room?.room_id) return;
    markRoomThreadsRead(room.room_id, Object.fromEntries(roomThreads.map((thread) => [thread.rootSeq, thread.lastSeq])));
  }, [room?.room_id, roomThreads]);
  const composerThreads = useComposerThreads({
    threads: roomThreads,
    membersById,
    onOpenThread: onOpenListedThread,
    onMarkAllRead: onMarkThreadsRead,
    onRename: feed.renameThread,
  });
  /* A selection inside one message offers to quote just that part. */
  useEffect(() => {
    const onUp = () => {
      const sel = window.getSelection?.();
      const text = sel && !sel.isCollapsed ? sel.toString().trim() : "";
      const node = text ? sel.anchorNode?.parentElement?.closest?.("[data-seq]") : null;
      const focusNode = text ? sel.focusNode?.parentElement?.closest?.("[data-seq]") : null;
      if (!node || node !== focusNode || !scrollRef.current?.contains(node)) {
        setSelection(null);
        return;
      }
      const seq = Number(node.getAttribute("data-seq"));
      // Only words of that message: a selection inside its quote card, or
      // one the rule Main checks with would refuse, offers nothing.
      const excerpt = excerptOf(text, itemsRef.current.find((i) => i.seq === seq)?.text);
      if (!excerpt) {
        setSelection(null);
        return;
      }
      setSelection({ seq, text: excerpt, rect: sel.getRangeAt(0).getBoundingClientRect() });
    };
    document.addEventListener("mouseup", onUp);
    return () => document.removeEventListener("mouseup", onUp);
  }, []);
  /* Open or fold a thread. Opened from its expand control (its replies
     line, its task's lanes), it opens in place under its root and the
     view stays where it is: no trip down to its field, nor riding the
     room's bottom down as it grows ("Reply in thread" is what goes to the
     field, onOpenThread). Where a fold lands is in the layout effect
     below. `onlyOpen` never folds. */
  const foldAnchorRef = useRef(null);
  const focusThreadRef = useRef(null);
  const onToggleThread = useCallback((seq, node = null, onlyOpen = false) => {
    const isOpen = openThreadsRef.current.has(seq);
    if (isOpen && onlyOpen) return;
    /* Where the root and the thread's foot were when it was pressed:
       the fold lands by them (see below). */
    const host = scrollRef.current;
    const threadNode = isOpen ? host?.querySelector(`[data-testid="room-thread-inline"][data-thread-root="${seq}"]`) : null;
    const rootNode = threadNode?.closest(`[data-seq="${seq}"]`);
    foldAnchorRef.current = isOpen
      ? {
          seq,
          node,
          top: node ? node.getBoundingClientRect().top : null,
          rootTop: rootNode ? rootNode.getBoundingClientRect().top : null,
          foot: threadNode ? threadNode.getBoundingClientRect().bottom : null,
        }
      : null;
    if (!isOpen) {
      stickRef.current = false;
      setAtBottom(false);
    }
    const timers = foldTimersRef.current;
    clearTimeout(timers.get(seq));
    timers.delete(seq);
    if (isOpen) {
      setFoldingThreads((prev) => new Set(prev).add(seq));
      timers.set(
        seq,
        setTimeout(() => {
          timers.delete(seq);
          setFoldingThreads((prev) => {
            const next = new Set(prev);
            next.delete(seq);
            return next;
          });
        }, THREAD_MOTION_MS + 200),
      );
    }
    setOpenThreads((prev) => {
      const next = new Set(prev);
      if (isOpen) next.delete(seq);
      else next.add(seq);
      return next;
    });
  }, []);
  useLayoutEffect(() => {
    const anchor = foldAnchorRef.current;
    foldAnchorRef.current = null;
    const el = scrollRef.current;
    if (!anchor || !el) return undefined;
    const thread = el.querySelector(`[data-testid="room-thread-inline"][data-thread-root="${anchor.seq}"]`);
    const rootRow = thread?.closest(`[data-seq="${anchor.seq}"]`);
    /* Where a fold lands (#484), wherever it was pressed (the root's
       replies line, a reply's menu, the bar at the top, the thread's end):
       1. the root in view: it stays where it is, and the room comes up
          under it;
       2. the reader at the thread's end, with the room's messages after
          it in view: those stay where they are, and the root comes down
          onto them;
       3. otherwise (the root gone up, the end not in view): the root
          lands at the top, where its bar was.
       Each as far as the room's scroll allows. In motion, the room first
       drops, unseen, the part of the thread above the view, so the
       replies in view do not move: they close from below under a root
       coming down out of its bar (3), or from above, under the root
       coming down onto the room (2). */
    if (thread && rootRow && anchor.rootTop != null && anchor.foot != null) {
      const box = el.getBoundingClientRect();
      const headAt = box.top + THREAD_HEAD_TOP;
      const moving = Boolean(thread.dataset.moving);
      let raf = 0;
      const stop = () => cancelAnimationFrame(raf);
      if (anchor.rootTop >= headAt - 0.5) {
        const drift = rootRow.getBoundingClientRect().top - anchor.rootTop;
        if (Math.abs(drift) >= 0.5) el.scrollTop += drift;
        return undefined;
      }
      const cut = moving ? Math.max(0, box.top - thread.getBoundingClientRect().top) : 0;
      if (anchor.foot <= box.bottom - composerHeightRef.current) {
        if (cut > 0.5) {
          el.scrollTop -= cut;
          thread.dataset.foldCut = String(cut);
        }
        const hold = () => {
          const drift = thread.getBoundingClientRect().bottom - anchor.foot;
          if (Math.abs(drift) >= 0.5) el.scrollTop += drift;
          if (thread.dataset.moving) raf = requestAnimationFrame(hold);
        };
        if (moving) {
          thread.dataset.foldHold = "foot";
          raf = requestAnimationFrame(hold);
        } else hold();
        return stop;
      }
      const reach = Math.max(0, headAt - thread.getBoundingClientRect().top);
      if (!moving) {
        el.scrollTop += rootRow.getBoundingClientRect().top - headAt;
        return undefined;
      }
      el.scrollTop -= reach;
      thread.dataset.foldCut = String(reach);
      const lift = headAt - rootRow.getBoundingClientRect().top;
      const base = el.scrollTop;
      const t0 = performance.now();
      const bring = () => {
        const p = Math.min(1, (performance.now() - t0) / THREAD_MOTION_MS);
        el.scrollTop = base - lift * (1 - (1 - p) ** 3);
        if (p < 1) raf = requestAnimationFrame(bring);
      };
      if (lift > 0.5) raf = requestAnimationFrame(bring);
      return stop;
    }
    if (!anchor.node) return undefined;
    const node = anchor.node.isConnected
      ? anchor.node
      : el.querySelector(`[data-thread-root="${anchor.seq}"] [data-testid=room-thread-inline-fold]`) ||
        el.querySelector(`[data-seq="${anchor.seq}"]`);
    if (!node) return undefined;
    const drift = node.getBoundingClientRect().top - anchor.top;
    if (Math.abs(drift) >= 0.5) el.scrollTop += drift;
    return undefined;
  }, [openThreads]);
  /* "Reply in thread": the thread opens and its field takes the keys. */
  const onOpenThread = useCallback((seq) => {
    focusThreadRef.current = seq;
    setOpenThreads((prev) => new Set(prev).add(seq));
  }, []);
  useEffect(() => {
    const seq = focusThreadRef.current;
    if (seq == null) return undefined;
    let frames = 0;
    let raf = 0;
    const look = () => {
      const el = scrollRef.current;
      const field = el?.querySelector(`[data-thread-root="${seq}"] [data-testid=room-thread-inline-reply]`);
      const box = field?.querySelector("textarea");
      if (!el || !box) {
        if ((frames += 1) < 30) raf = requestAnimationFrame(look);
        return;
      }
      focusThreadRef.current = null;
      box.focus({ preventScroll: true });
      /* Into view above the room's own composer, which floats over the
         foot. While the thread grows, the view rides its growing edge down
         to the field, so what comes into view is the thread itself. */
      const thread = field.closest("[data-testid=room-thread-inline]");
      const until = performance.now() + THREAD_MOTION_MS + 120;
      const follow = () => {
        const bottom = el.getBoundingClientRect().bottom - composerHeightRef.current - 16;
        const edge = Math.min(field.getBoundingClientRect().bottom, thread ? thread.getBoundingClientRect().bottom : Infinity);
        const over = edge - bottom;
        if (over > 0.5) el.scrollTop += over;
        if (thread?.dataset.moving && performance.now() < until) raf = requestAnimationFrame(follow);
      };
      follow();
    };
    raf = requestAnimationFrame(look);
    return () => cancelAnimationFrame(raf);
  }, [openThreads]);
  /* #592: a search result opened this room at one message. Once the feed
     holds it, the room jumps there the way a quote does (a reply in a
     thread lands in its thread, opened under its root). The
     room first settles at its bottom, so the jump waits a moment. */
  const focusRequest = useMessageFocusRequest();
  const focusHandledRef = useRef(0);
  const focusTimerRef = useRef(0);
  const onJumpRef = useRef(onJump);
  onJumpRef.current = onJump;
  useEffect(() => () => clearTimeout(focusTimerRef.current), []);
  useEffect(() => {
    const request = focusRequest;
    if (!active || request?.scope !== "room" || request.roomId !== room?.room_id) return;
    if (request.nonce === focusHandledRef.current) return;
    const target = Number.isInteger(request.threadRoot) ? request.threadRoot : request.seq;
    if (!items.some((item) => item.seq === target)) return; // feed not there yet
    focusHandledRef.current = request.nonce;
    clearTimeout(focusTimerRef.current);
    focusTimerRef.current = setTimeout(() => {
      clearMessageFocus(request.nonce);
      if (Number.isInteger(request.threadRoot)) landInThread(request.threadRoot, request.seq);
      else onJumpRef.current(target);
    }, ROOM_FOCUS_SETTLE_MS);
  }, [focusRequest, active, room?.room_id, items, landInThread]);

  /* #606 the owner's read position. Opening the room (Teams showing it)
     marks it read and keeps what was unread before: the room lands with
     its first unread message at the top of the view, or at the start of
     its last message when nothing was unread, and the minimap marks the
     unread part while the room stays open. While it is open, what arrives
     is read as it comes; leaving it reads up to the end. A room marked
     unread by hand stays unread until it is opened again. */
  const [readLanding, setReadLanding] = useState(null);
  const landingSeqRef = useRef(0);
  useEffect(() => {
    if (!active || !room?.room_id) return undefined;
    const roomId = room.room_id;
    landingSeqRef.current += 1;
    const nonce = landingSeqRef.current;
    setReadLanding(null);
    setRoomRead(roomId, true)
      .then((reply) => {
        if (!reply || landingSeqRef.current !== nonce) return;
        setReadLanding({
          roomId,
          nonce,
          at: Date.now(),
          unreadCount: reply.before.unread_count,
          firstSeq: reply.before.first_unread_seq,
          handled: false,
        });
      })
      .catch(() => {
        // Not marked read: the room still opens where it was left.
        if (landingSeqRef.current !== nonce) return;
        setReadLanding({ roomId, nonce, at: Date.now(), unreadCount: 0, firstSeq: null, handled: false });
      });
    return () => {
      if (getRoomsState().markedUnread?.[roomId]) return;
      setRoomRead(roomId, true).catch(() => {});
    };
  }, [active, room?.room_id]);
  const readingThisRoom = Boolean(readLanding && readLanding.roomId === room?.room_id);
  const markedUnreadByHand = Boolean(room?.room_id && getRoomsState().markedUnread?.[room.room_id]);
  useEffect(() => {
    if (!active || !readingThisRoom || markedUnreadByHand) return;
    if (!((room?.unread_count || 0) > 0)) return;
    setRoomRead(room.room_id, true).catch(() => {});
  }, [active, readingThisRoom, markedUnreadByHand, room?.room_id, room?.unread_count]);
  /* #655: the opening lands once, as soon as the whole log is in (the
     feed reads all of it first) and before the room is drawn again: where
     the reader left it (the same row on the same line), or its first
     unread message at the top, or the bottom. A search result lands on its
     own (above). */
  useLayoutEffect(() => {
    const landing = readLanding;
    if (!active || !landing || landing.handled || landing.roomId !== room?.room_id) return;
    if (!feed.loaded) return; // the whole log first
    const messages = items.filter((item) => item.type === "message" && !item.pending);
    if (!messages.length) {
      openedRef.current = true;
      setReadLanding({ ...landing, handled: true });
      return;
    }
    let unreadKey = null;
    if (landing.unreadCount > 0) {
      const first = Number.isInteger(landing.firstSeq)
        ? messages.find((item) => item.seq >= landing.firstSeq)
        : null;
      unreadKey = (first || messages[messages.length - 1]).key;
    }
    setReadLanding({
      ...landing,
      handled: true,
      startKey: unreadKey,
      endKey: unreadKey ? messages[messages.length - 1].key : null,
    });
    openedRef.current = true;
    const searched =
      focusRequest?.scope === "room" && focusRequest.roomId === room?.room_id;
    if (searched) return;
    const saved = readChatReadingPosition(roomPositionKey(room.room_id));
    let target = null;
    if (saved && !saved.atBottom && railIndexRef.current.has(saved.messageId)) {
      target = { key: saved.messageId, within: TOP_LANDING_MARGIN - saved.offset };
    } else if (unreadKey) {
      target = { key: unreadKey, within: 0 };
    }
    if (!target) return; // the bottom, where the window already is
    const index = railIndexRef.current.get(target.key);
    if (index === undefined) return;
    stickRef.current = false;
    scrollToMessageIndex(index, "auto", { align: "top", within: target.within });
  }, [readLanding, active, room?.room_id, items, feed.loaded, focusRequest, scrollToMessageIndex]);
  const unreadRange = useMemo(() => {
    if (!readLanding || readLanding.roomId !== room?.room_id || !readLanding.startKey) return null;
    const start = railIndexByKey.get(readLanding.startKey);
    if (start === undefined) return null;
    const end = railIndexByKey.get(readLanding.endKey);
    return { start, end: end === undefined || end < start ? railMessages.length - 1 : end };
  }, [readLanding, room?.room_id, railIndexByKey, railMessages.length]);
  const [threadRootsOff] = useState(createThreadRootsOff);
  /* A long open thread, read from inside (#484): which thread runs past
     the composer now; the composer writes to it (below). */
  const [threadDock] = useState(createThreadDock);
  const dockedSeq = useThreadDocked(threadDock);
  const reacting = useMemo(
    () =>
      ownerId
        ? {
            ownerId,
            roomId: room?.room_id || null,
            threadRootsOff,
            threadDock,
            membersById,
            onReact,
            onOpenPicker,
            onQuote,
            onJump,
            onOpenThread,
            onToggleThread,
            onVote: feed.vote,
            onClosePoll: feed.closePoll,
          }
        : null,
    [ownerId, room?.room_id, threadRootsOff, threadDock, membersById, onReact, onOpenPicker, onQuote, onJump, onOpenThread, onToggleThread, feed.vote, feed.closePoll],
  );
  /* Each open thread has a field of its own, with its own quotes: quoting
     an agent in a thread answers it there and wakes it (#484). A field
     says where its quotes go; a quote card in a thread jumps within it. */
  const threadFieldsRef = useRef(new Map());
  const registerThreadField = useCallback((seq, field) => {
    const fields = threadFieldsRef.current;
    fields.set(seq, field);
    return () => {
      if (fields.get(seq) === field) fields.delete(seq);
    };
  }, []);
  /* The composer's addressee: the thread running past it, else the room.
     Each keeps its own draft. While its text field has the focus and text
     in it, the addressee holds: what is being typed never changes hands
     under the cursor (an empty field follows the scroll). */
  const [heldTarget, setHeldTarget] = useState(undefined);
  useEffect(() => setHeldTarget(undefined), [room?.room_id]);
  const composerTarget = heldTarget !== undefined ? heldTarget : dockedSeq;
  const composerTargetRef = useRef(composerTarget);
  composerTargetRef.current = composerTarget;
  useEffect(() => {
    if (heldTarget === undefined || heldTarget === dockedSeq) return;
    const text = composerRef.current?.querySelector('[data-testid="room-composer"] textarea')?.value || "";
    if (!text.trim()) setHeldTarget(dockedSeq);
  }, [heldTarget, dockedSeq]);
  useEffect(() => {
    threadDock.setTarget(composerTarget);
    // A thread's field had the focus as it went under: the composer takes it.
    if (composerTarget != null && threadDock.takeFocusPass()) {
      requestAnimationFrame(() => {
        const field = composerRef.current?.querySelector('[data-testid="room-composer"] textarea');
        if (!field) return;
        field.focus();
        field.setSelectionRange?.(field.value.length, field.value.length);
      });
    }
  }, [threadDock, composerTarget]);
  const [targetQuotes, setTargetQuotes] = useDraftQuotes(roomDraftKey(room?.room_id, composerTarget ?? undefined));
  const targetQuotesRef = useRef(targetQuotes);
  targetQuotesRef.current = targetQuotes;
  /* Writing to a thread, the composer is that thread's field: a quote in
     the thread lands here, as it would in the field at the thread's end. */
  useEffect(() => {
    if (composerTarget == null) return undefined;
    return registerThreadField(composerTarget, { quotesRef: targetQuotesRef, setQuotes: setTargetQuotes, boxRef: composerRef });
  }, [composerTarget, registerThreadField, setTargetQuotes]);
  const composerRoot = composerTarget == null ? null : items.find((i) => i.seq === composerTarget) || null;
  const onComposerFocus = (e) => {
    if (e.target.tagName === "TEXTAREA") setHeldTarget(composerTargetRef.current);
  };
  const onComposerBlur = (e) => {
    if (e.target.tagName === "TEXTAREA") setHeldTarget(undefined);
  };
  const onThreadQuote = useCallback(
    (rootSeq, item) => {
      const field = threadFieldsRef.current.get(rootSeq);
      if (!field) return;
      setQuoteNoticeAt(rootSeq);
      addQuote(field.quotesRef, field.setQuotes, item);
      requestAnimationFrame(() => field.boxRef.current?.querySelector("textarea")?.focus());
    },
    [addQuote],
  );
  const clearQuoteNotice = useCallback(() => setQuoteNotice(""), []);
  const onThreadJump = useCallback(
    (rootSeq, seq, threadRoot = null) => {
      if (seq === rootSeq || threadRoot === rootSeq) landInThread(rootSeq, seq);
      else onJump(seq, threadRoot);
    },
    [landInThread, onJump],
  );
  /* Rows in a thread react the same way but open no thread. One set of
     handlers per thread, kept while the room's are, so its rows stay
     drawn as they are. */
  const threadReactingCacheRef = useRef({ base: null, byRoot: new Map() });
  if (threadReactingCacheRef.current.base !== reacting) {
    threadReactingCacheRef.current = { base: reacting, byRoot: new Map() };
  }
  const threadReactingCache = threadReactingCacheRef.current.byRoot;
  const threadReactingFor = (rootSeq) => {
    if (!reacting) return null;
    let rowReacting = threadReactingCache.get(rootSeq);
    if (!rowReacting) {
      rowReacting = {
        ...reacting,
        onOpenThread: null,
        onToggleThread: null,
        onCollapseThread: (node) => onToggleThread(rootSeq, node),
        onQuote: (item) => onThreadQuote(rootSeq, item),
        onJump: (seq, threadRoot) => onThreadJump(rootSeq, seq, threadRoot),
        threadRoot: rootSeq,
        rootMember: shownItems.find((x) => x.seq === rootSeq)?.sender,
      };
      threadReactingCache.set(rootSeq, rowReacting);
    }
    return rowReacting;
  };
  /* The replies of each thread in the window that has any, or is open. */
  const threadReplies = useMemo(() => {
    const out = new Map();
    for (const item of shownItems) {
      if (item.type !== "message" || item.seq == null) continue;
      if (!item.thread && !openThreads.has(item.seq)) continue;
      out.set(
        item.seq,
        openReplies.get(item.seq) ||
          buildThread({ rootSeq: item.seq, events: feed.events, pending: feed.pending, members: rowMembers, t }).slice(1),
      );
    }
    return out;
  }, [shownItems, openThreads, openReplies, feed.events, feed.pending, rowMembers, t]);
  const pickerSeq = picker?.open ? picker.seq : null;
  const closePicker = useCallback(() => setPicker((prev) => (prev ? { ...prev, open: false } : prev)), []);
  const pickerExited = useCallback(() => setPicker((prev) => (prev && !prev.open ? null : prev)), []);

  if (!room) return null;

  /* A root's thread as its row draws it. Rows in a thread have none. */
  const threadView = (item) => {
    const replies = threadReplies.get(item.seq);
    if (!replies || !reacting) return null;
    const open = openThreads.has(item.seq);
    return {
      open,
      folding: !open && foldingThreads.has(item.seq),
      replies,
      pollsBySeq,
      renderReply: (reply) => renderRow(reply, threadReactingFor(item.seq), false),
      /* Passed closed too: a folding thread keeps its field until it has
         closed over it. Mounted only while the thread shows it. */
      composer: (
        <ThreadField
          roomId={room?.room_id}
          rootSeq={item.seq}
          members={feed.members}
          onSend={(draft) => feed.send(draft)}
          disabled={!feed.loaded}
          notice={quoteNoticeAt === item.seq ? quoteNotice : ""}
          onQuotesEdited={clearQuoteNotice}
          register={registerThreadField}
        />
      ),
    };
  };

  const renderRow = (item, rowReacting, withThread = true) => {
    if (item.type === "system") return <SystemLine key={item.key} item={item} />;
    const shared = {
      item,
      reacting: rowReacting,
      reactions: item.seq != null ? reactionsBySeq[item.seq] : undefined,
      poll: item.kind === "poll" && item.seq != null ? pollsBySeq[item.seq] : undefined,
      pickerOpen: item.seq != null && pickerSeq === item.seq,
      thread: withThread ? threadView(item) : null,
    };
    if (item.isOwner) return <OwnerMessage key={item.key} {...shared} membersById={membersById} />;
    return <MemberMessage key={item.key} {...shared} />;
  };

  const agentsLabel = t("rooms.header.summary", { members: activeMembers.length, online: agentsOnline });

  return (
    <div
      ref={viewRef}
      data-testid="room-view"
      data-room-id={room.room_id}
      style={{
        position: "absolute",
        top: 0,
        left: onFragment === "side_menu" ? sideMenuWidthCss(sideMenuWidth) : 0,
        right: 0,
        bottom: 0,
        overflow: "hidden",
        fontFamily: c.font,
        color: c.text,
        transition: sideMenuResizing ? "none" : "left 0.3s ease",
      }}
    >
      {/* No header bar: like a chat, the transcript runs the full height.
          Who is here sits in the app's top bar, at the left of the room's
          side, above the bar's fade rather than under it. */}
      {active && (
        <RoomMembersChip
          members={activeMembers}
          label={`${t("rooms.header.members")} · ${agentsLabel}`}
          title={agentsLabel}
          invites={feed.invites}
          onClick={() =>
            membersOpen
              ? closeMembers()
              : openMembers(activeMembers.some((m) => m.role !== "owner") ? null : "add")
          }
          sideMenuOpen={onFragment === "side_menu"}
          sideMenuWidth={sideMenuWidth}
          sideMenuResizing={sideMenuResizing}
        />
      )}

      {/* Own stacking context, as the chat's list has: the overlay
          scrollbar must not paint over the composer or the members button. */}
      <div style={{ position: "absolute", top: 0, left: 0, bottom: 0, right: 0, isolation: "isolate" }}>
        <div
          id={scrollHostId}
          ref={scrollRef}
          onScroll={onScroll}
          /* The chat's host class: no native bar, the minimap is the bar. */
          className="chat-scroll-host"
          data-testid="room-transcript"
          /* The reader taking the wheel ends a jump's landing. */
          onWheel={cancelSettle}
          onTouchMove={cancelSettle}
          onPointerDown={cancelSettle}
          style={{
            height: "100%",
            overflowY: "auto",
            boxSizing: "border-box",
            /* The minimap measures rows from here (offsetTop). */
            position: "relative",
            /* Room under the last message for its reactions and their
               add action, clear of the composer. */
            padding: `48px ${RIGHT_PADDING} ${composerHeight + 48}px ${SIDE_PADDING}px`,
            "--room-bottom-pad": `${composerHeight + 48}px`,
          }}
        >
          <div
            ref={columnRef}
            style={{
              width: "100%",
              maxWidth: COLUMN_WIDTH,
              minHeight: "100%",
              margin: "0 auto",
              display: "flex",
              flexDirection: "column",
              gap: 18,
            }}
          >
            {!hasMessages && feed.loaded && agents.length === 0 ? (
              <EmptyRoom onInvite={() => openMembers("add")} />
            ) : (
              <div style={{ marginTop: "auto" }} />
            )}
            {shownItems.map((item) => renderRow(item, reacting))}
            <TypingIndicator memberIds={feed.typing} ownerId={ownerId} membersById={membersById} />
          </div>
        </div>
        <MessageMinimap
          scrollHostId={scrollHostId}
          messagesRef={scrollRef}
          messageNodeRefs={messageNodeRefs}
          messages={railMessages}
          safeVisibleStart={railStart}
          scrollToMessageIndex={scrollToMessageIndex}
          scrollViewportByPage={scrollViewportByPage}
          onBackToBottom={backToBottom}
          bottomViewportInset={composerHeight}
          isDark={c.isDark}
          unreadStartIndex={unreadRange ? unreadRange.start : -1}
          unreadEndIndex={unreadRange ? unreadRange.end : -1}
        />
      </div>

      {/* The chat's floating composer: the transcript scrolls under it and
          fades out across its band. */}
      <div
        ref={composerRef}
        style={{ position: "absolute", left: 0, right: 0, bottom: 0, zIndex: Z.CONTENT_RAISED }}
        onFocus={onComposerFocus}
        onBlur={onComposerBlur}
      >
        <div
          aria-hidden
          style={{
            position: "absolute",
            inset: 0,
            pointerEvents: "none",
            background: `linear-gradient(to top, var(--pupu-background, ${
              c.isDark ? "rgb(18,18,18)" : "rgb(255,255,255)"
            }) 0px, var(--pupu-background, ${c.isDark ? "rgb(18,18,18)" : "rgb(255,255,255)"}) 44px, transparent 100%)`,
          }}
        />
        <div data-testid="room-composer-band" data-thread-target={composerTarget ?? undefined} style={{ position: "relative" }}>
          {feed.error && (
            <div style={{ fontSize: 12, color: statusColor("bad", c.isDark), textAlign: "center", padding: "0 24px 6px" }}>
              {t("rooms.error.load")} {feed.error.message || ""}
            </div>
          )}
          {reactError && (
            <div
              data-testid="room-react-error"
              role="alert"
              style={{ fontSize: 12, color: statusColor("bad", c.isDark), textAlign: "center", padding: "0 24px 6px" }}
            >
              {reactError}
            </div>
          )}
          <RoomComposer
            roomId={room?.room_id}
            members={feed.members}
            /* To a thread, a send stays where the reader is. */
            onSend={composerTarget == null ? onSend : (draft) => feed.send(draft)}
            disabled={!feed.loaded}
            quotes={composerTarget == null ? quotes : targetQuotes}
            onQuotesChange={composerTarget == null ? onQuotesChange : (next) => {
              setTargetQuotes(next);
              clearQuoteNotice();
            }}
            notice={quoteNoticeAt === composerTarget ? quoteNotice : ""}
            placeholder={composerTarget == null ? null : t("rooms.thread.placeholder")}
            threadRoot={composerTarget}
            footer={
              composerRoot ? (
                <ComposerThreadLine root={composerRoot} />
              ) : null
            }
            extraAction={composerThreads.action}
            extraPanel={composerThreads.panel}
          />
        </div>
      </div>

      {selection && (
        <SelectionQuotePill
          rect={selection.rect}
          onQuote={() => {
            const item = items.find((i) => i.seq === selection.seq);
            if (item) onQuote(item, selection.text);
          }}
        />
      )}

      {picker && (
        <EmojiPickerPanel
          open={picker.open}
          anchor={{ rect: picker.rect, align: picker.align }}
          onPick={(emoji) => {
            const seq = picker.seq;
            closePicker();
            onReact(seq, emoji, true);
          }}
          onClose={closePicker}
          onExited={pickerExited}
        />
      )}

      {membersMounted && (
      <RoomMembersPopover
        open={membersOpen}
        intent={membersIntent}
        onClose={closeMembers}
        onExited={membersExited}
        room={room}
        members={feed.members}
        invites={feed.invites}
        onboarding={feed.onboarding}
        skillVersion={feed.skillVersion}
        answeredMentions={feed.answeredMentions}
        onChanged={feed.reloadMembers}
      />
      )}
    </div>
  );
};

export default RoomView;
