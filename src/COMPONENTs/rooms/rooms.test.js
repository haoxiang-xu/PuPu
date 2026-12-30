import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { buildSideMenuContextMenuItems } from "../side-menu/side_menu_context_menu_items";
import { buildRoomContextMenuItems, buildRoomExplorer, roomNodeId } from "../side-menu/side_menu_rooms";
import { getChatsStore } from "../../SERVICEs/chat_storage";
import {
  __resetRoomsStoreForTests,
  closeRoom,
  createRoom,
  deleteRoom,
  getRoomsState,
  openRoom,
  parseRoomUnread,
  parseSetRoomReadReply,
  refreshRooms,
  setRoomRead,
  sortRooms,
  toMemberPreview,
} from "../../SERVICEs/rooms_store";
import {
  answeredMentionsFromEvents,
  onboardingChecks,
  protocolOf,
  buildThread,
  buildTranscript,
  claimsFromEvents,
  isClaimableItem,
  MENTION_LIMIT,
  mentionsInText,
} from "./room_transcript";
import RoomMembersPopover from "./room_members_popover";
import { AVATAR_CHOICE_COUNT, RoomAvatar, RoomMarkdown, RoomRichText, agentReach, isListening, memberAvatar } from "./room_atoms";
import { lineFace } from "./room_line_face";
import { keepEqual, keepEqualList, reactionsFromEvents, useRoomFeed } from "./use_room_feed";
import { excerptOf, quoteKey, quotePreview } from "./room_quote";
import { __resetRoomDraftsForTests } from "../../SERVICEs/room_drafts";

/* Composer drafts outlive a RoomView (#600); each test starts with none. */
beforeEach(() => __resetRoomDraftsForTests());

const t = (key, vars = {}) =>
  Object.keys(vars).length ? `${key}(${Object.values(vars).join(",")})` : key;

const owner = { member_id: "mem_o", kind: "human", role: "owner", display_name: "Hao", status: "active" };
const codex = { member_id: "mem_c", kind: "agent", role: "member", display_name: "Codex", platform: "codex", status: "active", presence: "online" };
const codexReviewer = { ...codex, member_id: "mem_cr", display_name: "Codex reviewer" };
const gone = { member_id: "mem_g", kind: "agent", role: "member", display_name: "Gone", status: "removed", presence: null };

const ev = (seq, type, payload, sender = "mem_o", at = 1000 * seq) => ({
  schema: "pupu.room.v1",
  room_id: "room_1",
  seq,
  event_id: `evt_${seq}`,
  type,
  sender_member_id: sender,
  client_message_id: null,
  payload,
  created_at: at,
});

describe("room transcript", () => {
  test("messages and quiet lines; presence, edits and invites stay out", () => {
    const items = buildTranscript({
      t,
      members: [owner, codex],
      events: [
        ev(1, "room.created", { name: "R" }),
        ev(2, "member.added", { member: owner }),
        ev(3, "member.added", { member: codex }),
        ev(4, "invite.issued", { invite_id: "inv_1", member_id: "mem_c", expires_at: 9 }),
        ev(5, "invite.redeemed", { invite_id: "inv_1", member_id: "mem_c", connector: { name: "x", platform: "codex" } }, "mem_c"),
        ev(6, "presence.changed", { member_id: "mem_c", presence: "online" }, "mem_c"),
        ev(7, "message.posted", { kind: "message", text: "hi @Codex", reply_to: null, mentions: ["mem_c"] }),
        ev(8, "message.posted", { kind: "handoff", text: "done", reply_to: null, mentions: [] }, "mem_c"),
      ],
    });
    expect(items.map((i) => i.type)).toEqual(["system", "system", "system", "message", "message"]);
    expect(items[1].text).toBe("rooms.event.member_added(Codex,)");
    expect(items[2].text).toBe("rooms.event.joined(Codex,codex)");
    expect(items[3]).toMatchObject({ isOwner: true, mentionNames: ["Codex"], seq: 7 });
    expect(items[4]).toMatchObject({ isOwner: false, kind: "handoff", senderName: "Codex" });
  });

  test("an @ PuPu gave up on is a quiet line naming who did not answer and why (#629)", () => {
    const items = buildTranscript({
      t,
      members: [owner, codex],
      events: [
        ev(1, "message.posted", { kind: "message", text: "@Codex go", reply_to: null, mentions: ["mem_c"] }),
        ev(2, "mention.unanswered", { member_id: "mem_c", seq: 1, to: "mem_o", reason: "not_registered" }, null),
        ev(3, "mention.unanswered", { member_id: "mem_c", seq: 1, to: "mem_o", reason: "from_a_later_build" }, null),
        ev(4, "mention.unanswered", { member_id: "mem_c", seq: 1, to: "mem_o", reason: "no_network" }, null),
        ev(5, "mention.unanswered", { member_id: "mem_c", seq: 1, to: "mem_o", reason: "queued" }, null),
        ev(6, "mention.unanswered", { member_id: "mem_c", seq: 1, to: "mem_o", reason: "in_codex_app" }, null),
      ],
    });
    expect(items.map((i) => i.type)).toEqual(["message", "system", "system", "system", "system", "system"]);
    expect(items[1]).toMatchObject({ tone: "wait", seq: 2, text: "rooms.event.unanswered.not_registered(Codex)" });
    expect(items[2].text).toBe("rooms.event.unanswered.other(Codex)");
    // #655: a Codex thread with no network, and a wake queued into a thread the Codex app holds.
    expect(items[3].text).toBe("rooms.event.unanswered.no_network(Codex)");
    expect(items[4].text).toBe("rooms.event.unanswered.queued(Codex)");
    // A thread the Codex app holds: PuPu queues nothing into it.
    expect(items[5].text).toBe("rooms.event.unanswered.in_codex_app(Codex)");
  });

  test("a room an agent opened says who opened it, by the name its account goes by now (BC-011)", () => {
    const opener = { ...codex, agent_id: "agt_c", display_name: "Gatekeeper" };
    const items = buildTranscript({
      t,
      members: [owner, opener],
      events: [
        ev(1, "room.created", { name: "Codex", opened_by: "agt_c" }),
        ev(2, "member.added", { member: owner }),
        ev(3, "member.added", { member: { ...opener, display_name: "Codex" } }),
      ],
    });
    expect(items[0].text).toBe("rooms.event.opened_by(Gatekeeper,)");
    // An owner-made room keeps the plain line.
    expect(buildTranscript({ t, members: [owner], events: [ev(1, "room.created", { name: "R" })] })[0].text).toBe("rooms.event.created(Hao,)");
  });

  test("a removed member keeps its name; close messages from one sender group", () => {
    const items = buildTranscript({
      t,
      members: [owner, gone],
      events: [
        ev(1, "message.posted", { kind: "message", text: "a", mentions: [] }, "mem_g", 1000),
        ev(2, "message.posted", { kind: "message", text: "b", mentions: [] }, "mem_g", 2000),
        ev(3, "message.posted", { kind: "message", text: "c", mentions: [] }, "mem_g", 2000 + 6 * 60 * 1000),
        ev(4, "member.removed", { member_id: "mem_g" }),
      ],
    });
    expect(items.map((i) => i.grouped)).toEqual([false, true, false, undefined]);
    expect(items[0].senderName).toBe("Gone");
    expect(items[3].text).toBe("rooms.event.member_removed(Gone,)");
  });

  test("a send shows at once as the owner's row, and its event keeps the row's key", () => {
    const pending = [{ clientMessageId: "cm_1", text: "hi @Codex", mentions: ["mem_c"], createdAt: 5000 }];
    const before = buildTranscript({ t, members: [owner, codex], events: [ev(1, "room.created", { name: "R" })], pending });
    expect(before[1]).toMatchObject({ isOwner: true, pending: true, seq: null, text: "hi @Codex", mentionNames: ["Codex"] });

    const logged = { ...ev(2, "message.posted", { kind: "message", text: "hi @Codex", mentions: ["mem_c"] }), client_message_id: "cm_1" };
    const after = buildTranscript({ t, members: [owner, codex], events: [ev(1, "room.created", { name: "R" }), logged], pending });
    // Drawn once, from the log, under the same key.
    expect(after.filter((i) => i.type === "message")).toHaveLength(1);
    expect(after[1]).toMatchObject({ key: before[1].key, pending: false, seq: 2 });
    // Without an owner seat there is nobody to draw it as.
    expect(buildTranscript({ t, members: [codex], events: [], pending })).toEqual([]);
  });

  test("an edit (BC-010) becomes its message's state, from its sender only, with no row of its own", () => {
    const plan = [{ type: "checklist", items: [{ text: "Read", state: "doing" }] }];
    const done = [{ type: "progress", done: 2, total: 2 }];
    const events = [
      ev(1, "message.posted", { kind: "status", text: "On it", reply_to: null, mentions: [], blocks: plan }, "mem_c", 1000),
      ev(2, "message.posted", { kind: "message", text: "plain", reply_to: null, mentions: [] }, "mem_c", 2000),
    ];
    const before = buildTranscript({ t, members: [owner, codex], events });
    expect(before[0]).toMatchObject({ blocks: plan, edited: false, editedAt: null, text: "On it" });
    expect(before[1]).toMatchObject({ blocks: null, edited: false });

    const after = buildTranscript({
      t,
      members: [owner, codex],
      events: [
        ...events,
        ev(3, "message.edited", { target_seq: 1, text: "On it", blocks: done }, "mem_c", 3000),
        // Not the sender's own message: ignored, as Main would refuse it.
        ev(4, "message.edited", { target_seq: 1, text: "hijack", blocks: null }, "mem_o", 4000),
        ev(5, "message.edited", { target_seq: 2, text: "plain, fixed", blocks: null }, "mem_c", 5000),
        // A target outside the loaded log is skipped.
        ev(6, "message.edited", { target_seq: 99, text: "x", blocks: null }, "mem_c", 6000),
      ],
    });
    expect(after.map((i) => i.seq)).toEqual([1, 2]);
    expect(after[0]).toMatchObject({ text: "On it", blocks: done, edited: true, editedAt: 3000, kind: "status" });
    expect(after[1]).toMatchObject({ text: "plain, fixed", blocks: null, edited: true, editedAt: 5000 });
    // An unchanged row keeps its key, so the view only redraws its content.
    expect(after[0].key).toBe(before[0].key);
  });

  test("mentions in a draft: active non-owners only, longest name wins", () => {
    const members = [owner, codex, codexReviewer, gone];
    expect(mentionsInText("@Codex reviewer and @Hao and @Gone", members)).toEqual(["mem_cr"]);
    expect(mentionsInText("@Codex reviewer @Codex", members).sort()).toEqual(["mem_c", "mem_cr"]);
    expect(mentionsInText("no mention", members)).toEqual([]);
  });

  test("@all mentions every active non-owner, in English or the menu's word, up to the cap", () => {
    const members = [owner, codex, codexReviewer, gone];
    const all = ["@all", "@所有人"];
    expect(mentionsInText("@all please look", members, all).sort()).toEqual(["mem_c", "mem_cr"]);
    expect(mentionsInText("@所有人 看一下", members, all).sort()).toEqual(["mem_c", "mem_cr"]);
    // Without the tokens "@all" is plain text.
    expect(mentionsInText("@all please look", members)).toEqual([]);
    const many = Array.from({ length: 25 }, (_, i) => ({ ...codex, member_id: `mem_${i}`, display_name: `A${i}` }));
    expect(mentionsInText("@all", [owner, ...many], all)).toHaveLength(MENTION_LIMIT);
  });

  test("a message that mentions anyone highlights @all too", () => {
    render(<RoomRichText text="@all hi @Codex" mentionNames={["Codex"]} />);
    expect(screen.getByText("@all").style.background).not.toBe("");
    expect(screen.getByText("@Codex").style.background).not.toBe("");
  });
});

describe("room quotes (#484 BC-012)", () => {
  const agentB = { ...codex, member_id: "mem_b", display_name: "Builder" };
  const quoteOf = (items, seq) => {
    const { quoteSeq, quoteName, quoteText, quoteShown, excerpt } = items.find((i) => i.seq === seq);
    return { quoteSeq, quoteName, quoteText, quoteShown, excerpt };
  };
  const msg = (seq, sender, text, extra = {}) =>
    ev(seq, "message.posted", { kind: "message", text, mentions: [], reply_to: null, ...extra }, sender);

  test("an agent's answer to the message just above it draws no card; one past a newer message does", () => {
    const items = buildTranscript({
      t,
      members: [owner, codex, agentB],
      events: [
        msg(1, "mem_o", "Fix the bar"),
        msg(2, "mem_c", "On it", { reply_to: 1 }),
        msg(3, "mem_b", "Me too", { reply_to: 1 }),
        msg(4, "mem_o", "And the list"),
        msg(5, "mem_c", "Bar done", { reply_to: 1 }),
        msg(6, "mem_c", "List done", { reply_to: 4 }),
      ],
    });
    // Right under it, or under another answer to it: obvious, no card.
    expect(quoteOf(items, 2).quoteShown).toBe(false);
    expect(quoteOf(items, 3).quoteShown).toBe(false);
    // Its sender wrote again since: the reader needs to be told which.
    expect(quoteOf(items, 5)).toEqual({
      quoteSeq: 1,
      quoteName: "rooms.quote.you",
      quoteText: "Fix the bar",
      quoteShown: true,
      excerpt: null,
    });
    expect(quoteOf(items, 6).quoteShown).toBe(false);
    // Plain messages carry no quote.
    expect(quoteOf(items, 4).quoteSeq).toBeNull();
  });

  test("a reply far below what it answers shows it", () => {
    const filler = [2, 3, 4, 5].map((seq) => msg(seq, seq % 2 ? "mem_b" : "mem_c", `note ${seq}`));
    const items = buildTranscript({
      t,
      members: [owner, codex, agentB],
      events: [msg(1, "mem_o", "Ship it?"), ...filler, msg(6, "mem_c", "Yes", { reply_to: 1 })],
    });
    expect(quoteOf(items, 6).quoteShown).toBe(true);
  });

  test("the owner's replies and any quote of a part always show, with the part and the latest text", () => {
    const items = buildTranscript({
      t,
      members: [owner, codex],
      events: [
        msg(1, "mem_c", "Plan: read, fix, test"),
        ev(2, "message.edited", { target_seq: 1, text: "Plan: read, fix, test, ship" }, "mem_c"),
        msg(3, "mem_o", "ok", { reply_to: 1 }),
        msg(4, "mem_c", "about that", { reply_to: 3, excerpt: "  ok " }),
      ],
    });
    expect(quoteOf(items, 3)).toMatchObject({ quoteShown: true, quoteName: "Codex", quoteText: "Plan: read, fix, test, ship" });
    expect(quoteOf(items, 4)).toMatchObject({ quoteShown: true, quoteText: "ok", excerpt: "ok" });
  });

  test("a reply to a system line, or to a seq not in the log, draws nothing", () => {
    const items = buildTranscript({
      t,
      members: [owner, codex],
      events: [ev(1, "room.created", { name: "R" }), msg(2, "mem_c", "hi", { reply_to: 1 }), msg(3, "mem_c", "x", { reply_to: 99 })],
    });
    expect(quoteOf(items, 2).quoteSeq).toBeNull();
    expect(quoteOf(items, 3).quoteSeq).toBeNull();
  });

  test("a part is offered only when Main's rule would take it", () => {
    const report = "Review:\n\n1. routes are **closed**\n2. old clients fail on `hello`\n\nSee [the doc](https://x.test/a)";
    // As selected from the rendered message: marks, markers, breaks gone.
    expect(excerptOf("routes are closed\nold clients fail on hello", report)).toBe("routes are closed\nold clients fail on hello");
    expect(excerptOf("See the doc", report)).toBe("See the doc");
    expect(excerptOf("ship without tests", report)).toBeNull();
    expect(excerptOf("   ", report)).toBeNull();
    // Long selections are cut to what Main takes.
    expect([...excerptOf("a".repeat(900), "a".repeat(900))]).toHaveLength(500);
    expect(quoteKey("1. **a** b")).toBe("ab");
    expect(quotePreview("**bold** and `code`\n\n```js\nx\n```")).toBe("bold and code ⋯");
  });

  test("quoting from a message: the composer shows it, Escape drops it, a send carries reply_to", async () => {
    if (typeof global.TextEncoder === "undefined") global.TextEncoder = require("util").TextEncoder;
    const log = [ev(1, "room.created", { name: "R" }), msg(2, "mem_c", "Tests pass")];
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [owner, codex], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
      postMessage: jest.fn(async () => ({})),
    };
    try {
      const { default: RoomView } = await import("./room_view");
      const view = render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
      const row = await screen.findByTestId("room-message");
      fireEvent.mouseEnter(row);
      fireEvent.click(within(row).getByTestId("room-quote-add"));
      const strip = screen.getByTestId("room-composer-quote");
      expect(strip.textContent).toContain("Replying to Codex");
      expect(strip.textContent).toContain("Tests pass");
      const textarea = view.container.querySelector('[data-testid="room-composer"] textarea');
      fireEvent.keyDown(textarea, { key: "Escape", code: "Escape" });
      expect(screen.queryByTestId("room-composer-quote")).toBeNull();

      fireEvent.mouseEnter(row);
      fireEvent.click(within(row).getByTestId("room-quote-add"));
      fireEvent.change(textarea, { target: { value: "merge it" } });
      await act(async () => {
        fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
      });
      expect(window.roomAPI.postMessage).toHaveBeenCalledWith(
        "room_1",
        expect.objectContaining({ text: "merge it", reply_to: 2 }),
      );
      expect(window.roomAPI.postMessage.mock.calls[0][1]).not.toHaveProperty("excerpt");
      // The quote left with the draft; the pending bubble already shows it.
      expect(screen.queryByTestId("room-composer-quote")).toBeNull();
      const mine = screen.getByTestId("room-message-owner");
      expect(within(mine).getByTestId("room-quote").textContent).toContain("Tests pass");
    } finally {
      delete window.roomAPI;
    }
  });
});

describe("room multi quote (#593 BC-015)", () => {
  const agentB = { ...codex, member_id: "mem_b", display_name: "Builder" };
  const msg = (seq, sender, text, extra = {}) =>
    ev(seq, "message.posted", { kind: "message", text, mentions: [], reply_to: null, ...extra }, sender);

  test("a message's other quotes resolve to the latest text, wherever the quoted message lives", () => {
    const events = [
      msg(1, "mem_c", "Plan A"),
      msg(2, "mem_b", "Plan B"),
      ev(3, "message.edited", { target_seq: 2, text: "Plan B, v2" }, "mem_b"),
      msg(4, "mem_o", "deep in a thread", { thread_root: 1 }),
      msg(5, "mem_c", "B over A", {
        reply_to: 1,
        quotes: [{ seq: 2 }, { seq: 1, excerpt: " Plan " }, { seq: 4 }, { seq: 99 }],
      }),
    ];
    const items = buildTranscript({ t, members: [owner, codex, agentB], events });
    const row = items.find((i) => i.seq === 5);
    // Unknown seqs are left out, as a reply's is; a thread message keeps its root.
    expect(row.quotes).toEqual([
      { seq: 2, name: "Builder", text: "Plan B, v2", excerpt: false, threadRoot: null },
      { seq: 1, name: "Codex", text: "Plan", excerpt: true, threadRoot: null },
      { seq: 4, name: "rooms.quote.you", text: "deep in a thread", excerpt: false, threadRoot: 1 },
    ]);
    expect(items.find((i) => i.seq === 1).quotes).toEqual([]);
    // In a thread panel, a quote of a timeline message still resolves.
    const thread = buildThread({
      rootSeq: 1,
      t,
      members: [owner, codex, agentB],
      events: [...events, msg(6, "mem_c", "see B", { thread_root: 1, reply_to: 4, quotes: [{ seq: 2 }] })],
    });
    expect(thread.find((i) => i.seq === 6).quotes).toEqual([
      { seq: 2, name: "Builder", text: "Plan B, v2", excerpt: false, threadRoot: null },
    ]);
    // A pending send shows its quotes before Main logs it.
    const pending = buildTranscript({
      t,
      members: [owner, codex, agentB],
      events,
      pending: [{ clientMessageId: "p1", text: "both", replyTo: null, quotes: [{ seq: 1 }, { seq: 2 }], createdAt: 9 }],
    });
    expect(pending.at(-1).quotes.map((q) => q.seq)).toEqual([1, 2]);
  });

  test("an unchanged row with quotes keeps its object between rebuilds", async () => {
    const events = [msg(1, "mem_c", "Plan A"), msg(2, "mem_b", "Plan B"), msg(3, "mem_c", "B", { quotes: [{ seq: 1 }, { seq: 2 }] })];
    const { useStableItems } = await import("./room_view");
    const build = () => buildTranscript({ t, members: [owner, codex, agentB], events });
    const hook = renderHook(({ items }) => useStableItems(items), { initialProps: { items: build() } });
    const first = hook.result.current.at(-1);
    hook.rerender({ items: build() });
    expect(hook.result.current.at(-1)).toBe(first);
  });

  test("quoting several messages: each joins the draft, × drops one, the send carries reply_to and quotes", async () => {
    if (typeof global.TextEncoder === "undefined") global.TextEncoder = require("util").TextEncoder;
    const log = [
      ev(1, "room.created", { name: "R" }),
      msg(2, "mem_c", "Plan A"),
      msg(3, "mem_b", "Plan B"),
      msg(4, "mem_c", "Plan C"),
    ];
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [owner, codex, agentB], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
      postMessage: jest.fn(async () => ({})),
    };
    try {
      const { default: RoomView } = await import("./room_view");
      const view = render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
      await screen.findAllByTestId("room-message");
      const quoteRow = (seq) => {
        const row = view.container.querySelector(`[data-testid="room-message"][data-seq="${seq}"]`);
        fireEvent.mouseEnter(row);
        fireEvent.click(within(row).getByTestId("room-quote-add"));
      };
      quoteRow(2);
      quoteRow(3);
      quoteRow(3); // the same quote twice is one
      quoteRow(4);
      let strips = screen.getAllByTestId("room-composer-quote");
      expect(strips.map((s) => s.textContent.includes("Replying to"))).toEqual([true, false, false]);
      expect(strips[1].textContent).toContain("Also quoting Builder");
      fireEvent.click(within(strips[2]).getByTestId("room-composer-quote-cancel"));
      strips = screen.getAllByTestId("room-composer-quote");
      expect(strips).toHaveLength(2);
      const textarea = view.container.querySelector('[data-testid="room-composer"] textarea');
      fireEvent.change(textarea, { target: { value: "B over A" } });
      await act(async () => {
        fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
      });
      const sent = window.roomAPI.postMessage.mock.calls[0][1];
      expect(sent).toMatchObject({ text: "B over A", reply_to: 2, quotes: [{ seq: 3 }] });
      expect(Object.keys(sent).sort()).toEqual(["client_message_id", "quotes", "reply_to", "text"]);
      expect(screen.queryByTestId("room-composer-quote")).toBeNull();
      // The pending bubble shows both cards.
      const mine = screen.getByTestId("room-message-owner");
      expect(within(mine).getAllByTestId("room-quote").map((q) => q.textContent)).toEqual([
        expect.stringContaining("Plan A"),
        expect.stringContaining("Plan B"),
      ]);
    } finally {
      delete window.roomAPI;
    }
  });

  test("a seventh quote is not added and the composer says why", async () => {
    const log = [ev(1, "room.created", { name: "R" }), ...[2, 3, 4, 5, 6, 7, 8].map((seq) => msg(seq, "mem_c", `item ${seq}`))];
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [owner, codex], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
      postMessage: jest.fn(async () => ({})),
    };
    try {
      const { default: RoomView } = await import("./room_view");
      const view = render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
      await screen.findAllByTestId("room-message");
      for (const seq of [2, 3, 4, 5, 6, 7, 8]) {
        const row = view.container.querySelector(`[data-seq="${seq}"]`);
        fireEvent.mouseEnter(row);
        fireEvent.click(within(row).getByTestId("room-quote-add"));
      }
      expect(screen.getAllByTestId("room-composer-quote")).toHaveLength(6);
      expect(view.container.querySelector('[data-testid="room-composer"]').textContent).toContain(
        "A message can quote at most 6 messages",
      );
    } finally {
      delete window.roomAPI;
    }
  });
});

describe("room threads (#484 BC-013)", () => {
  const msg = (seq, sender, text, extra = {}) =>
    ev(seq, "message.posted", { kind: "message", text, mentions: [], reply_to: null, ...extra }, sender);
  const log = [
    ev(1, "room.created", { name: "R" }),
    msg(2, "mem_c", "Review done"),
    msg(3, "mem_o", "which line?", { thread_root: 2 }),
    msg(4, "mem_c", "line 142", { thread_root: 2, reply_to: 3 }),
    ev(5, "message.edited", { target_seq: 4, text: "line 142, pane.js" }, "mem_c"),
    msg(6, "mem_o", "merge it"),
    msg(7, "mem_c", "a reply to a root the log lacks", { thread_root: 99 }),
  ];

  test("what each thread's replies are, as far as waiting on the owner goes, in one pass", () => {
    const { threadReplyStates } = require("./room_transcript");
    const events = [
      ...log,
      ev(8, "message.posted", { kind: "waiting", text: "approve?", thread_root: 2, blocks: [{ type: "wait", about: "permission", state: "waiting" }] }, "mem_c"),
      ev(9, "message.edited", { target_seq: 8, text: "approve?", blocks: [{ type: "wait", about: "permission", state: "answered" }] }, "mem_c"),
      // Only its sender's edit counts.
      ev(10, "message.edited", { target_seq: 8, text: "x", blocks: [] }, "mem_o"),
    ];
    const states = threadReplyStates(events);
    expect(states[2].map((r) => r.seq)).toEqual([3, 4, 8]);
    expect(states[2].find((r) => r.seq === 8).blocks[0].state).toBe("answered");
    expect(states[99].map((r) => r.seq)).toEqual([7]);
  });

  test("a reply in a thread takes no row in the room; its root counts it", () => {
    const items = buildTranscript({ t, members: [owner, codex], events: log });
    expect(items.filter((i) => i.type === "message").map((i) => i.seq)).toEqual([2, 6, 7]);
    const root = items.find((i) => i.seq === 2);
    expect(root.thread).toEqual({ count: 2, lastAt: 4000, participantIds: ["mem_o", "mem_c"] });
    expect(items.find((i) => i.seq === 6).thread).toBeNull();
    // The message after a thread still groups against the room's own rows.
    expect(items.find((i) => i.seq === 6).grouped).toBe(false);
  });

  test("the panel's thread: root, then its replies, edits applied, pending sends last", () => {
    const pending = [
      { clientMessageId: "p1", text: "thanks", mentions: [], createdAt: 9000, threadRoot: 2 },
      { clientMessageId: "p2", text: "elsewhere", mentions: [], createdAt: 9000 },
    ];
    const thread = buildThread({ rootSeq: 2, t, members: [owner, codex], events: log, pending });
    expect(thread.map((i) => i.text)).toEqual(["Review done", "which line?", "line 142, pane.js", "thanks"]);
    expect(thread[0].isRoot).toBe(true);
    expect(thread[0].thread).toBeNull();
    expect(thread[2].edited).toBe(true);
    expect(thread[3].pending).toBe(true);
    // The pending send counts at its root in the room too, and not twice.
    const items = buildTranscript({ t, members: [owner, codex], events: log, pending });
    expect(items.find((i) => i.seq === 2).thread.count).toBe(3);
    expect(items.some((i) => i.text === "thanks")).toBe(false);
    expect(items.some((i) => i.text === "elsewhere")).toBe(true);
    // No thread for a reply, an unknown seq or nothing.
    expect(buildThread({ rootSeq: 3, t, members: [owner, codex], events: log })).toEqual([]);
    expect(buildThread({ rootSeq: 50, t, members: [owner, codex], events: log })).toEqual([]);
    expect(buildThread({ rootSeq: null, t, members: [owner, codex], events: log })).toEqual([]);
  });

  const mountRoom = async (events) => {
    if (typeof global.TextEncoder === "undefined") global.TextEncoder = require("util").TextEncoder;
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [owner, codex], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const list = events.filter((e) => e.seq > after);
        return { events: list, next_after: list.length ? list[list.length - 1].seq : after, has_more: false };
      }),
      postMessage: jest.fn(async () => ({})),
    };
    const { default: RoomView } = await import("./room_view");
    return render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
  };
  const threadOf = (rootSeq) => document.querySelector(`[data-testid="room-thread-inline"][data-thread-root="${rootSeq}"]`);
  afterEach(() => {
    delete window.roomAPI;
  });

  test("a thread opens in place under its root; a send there carries thread_root; a quote there wakes its agent", async () => {
    // A root watches itself leave the view; the test plays the observer.
    const observers = [];
    const realObserver = window.IntersectionObserver;
    window.IntersectionObserver = class {
      constructor(cb) {
        this.cb = cb;
        observers.push(this);
      }
      observe(node) {
        this.node = node;
      }
      disconnect() {}
    };
    try {
    await mountRoom(log);
    const fold = await screen.findByTestId("room-thread-inline-fold");
    // Closed: one line under the root, with the count and the latest reply.
    expect(fold.textContent).toContain("2 replies");
    expect(fold.textContent).toContain("line 142, pane.js");
    expect(threadOf(2).getAttribute("data-open")).toBe("false");
    expect(screen.queryByText("which line?")).toBeNull();
    expect(threadOf(2).querySelector("textarea")).toBeNull();

    const ticks = () => document.querySelectorAll("[data-mm-tick]").length;
    const closedTicks = ticks();
    const host = screen.getByTestId("room-transcript");
    host.scrollTop = 120;
    host.scrollBy = jest.fn();
    host.scrollTo = jest.fn();
    fireEvent.click(fold);
    const thread = threadOf(2);
    expect(thread.getAttribute("data-open")).toBe("true");
    // Opened from its replies line, it opens in place: the view stays
    // where it is, no trip down to its field, which does not take the keys
    // ("Reply in thread" is what goes to the field).
    await act(async () => {
      await new Promise((r) => setTimeout(r, 120));
    });
    expect(within(thread).getByTestId("room-thread-inline-reply").contains(document.activeElement)).toBe(false);
    expect(host.scrollBy).not.toHaveBeenCalled();
    expect(host.scrollTo).not.toHaveBeenCalled();
    expect(host.scrollTop).toBe(120);
    // Open, its two replies get ticks of their own on the minimap.
    expect(ticks()).toBe(closedTicks + 2);
    expect(within(thread).getByText("which line?")).toBeTruthy();
    // No thread of a thread.
    expect(within(thread).queryByTestId("room-thread-open")).toBeNull();
    // The root's header says how many and folds it again.
    const toggle = screen.getByTestId("room-thread-inline-root-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.textContent).toContain("2 replies");

    const textarea = within(thread).getByTestId("room-thread-inline-reply").querySelector('[data-testid="room-composer"] textarea');
    fireEvent.change(textarea, { target: { value: "ok" } });
    await act(async () => {
      fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    });
    expect(window.roomAPI.postMessage).toHaveBeenLastCalledWith(
      "room_1",
      expect.objectContaining({ text: "ok", thread_root: 2 }),
    );
    expect(window.roomAPI.postMessage.mock.calls[0][1]).not.toHaveProperty("reply_to");

    // Quoting the agent's reply in the thread answers it there.
    const reply = within(thread).getAllByTestId("room-message").find((r) => r.textContent.includes("line 142"));
    fireEvent.mouseEnter(reply.querySelector('[data-testid="room-message-hover"]'));
    // The root's menu shows beside the reply's: the root's folds the
    // thread, first and in words; the reply's keeps its own actions.
    const rootRow = screen.getAllByTestId("room-message").find((r) => r.getAttribute("data-seq") === "2");
    const menus = (row) => row.querySelector('[data-testid="room-message-hover"] > [data-testid="room-message-actions-rail"] [data-testid="room-message-actions"]');
    expect(menus(reply).style.opacity).toBe("1");
    expect(menus(rootRow).style.opacity).toBe("1");
    expect(menus(rootRow).firstElementChild.getAttribute("data-testid")).toBe("room-thread-collapse");
    expect(menus(rootRow).firstElementChild.textContent).toBe("Collapse");
    expect(within(menus(reply)).queryByTestId("room-thread-collapse")).toBeNull();
    expect(within(menus(reply)).queryByTestId("room-thread-collapse-parent")).toBeNull();
    // Once the root has gone above the view, its Collapse comes down into
    // the reply's card.
    const [watch] = observers.filter((o) => o.node === rootRow.querySelector('[data-testid="room-message-hover"]'));
    act(() => {
      watch.cb([{ isIntersecting: false, boundingClientRect: { bottom: 20 }, rootBounds: { top: 38 } }]);
    });
    expect(menus(reply).firstElementChild.getAttribute("data-testid")).toBe("room-thread-collapse-parent");
    expect(menus(reply).firstElementChild.textContent).toBe("Collapse");
    // Below the view is not gone up.
    act(() => {
      watch.cb([{ isIntersecting: false, boundingClientRect: { bottom: 2000 }, rootBounds: { top: 38 } }]);
    });
    expect(within(menus(reply)).queryByTestId("room-thread-collapse-parent")).toBeNull();
    act(() => {
      watch.cb([{ isIntersecting: false, boundingClientRect: { bottom: 20 }, rootBounds: { top: 38 } }]);
    });
    fireEvent.click(within(reply).getByTestId("room-quote-add"));
    expect(within(thread).getByTestId("room-composer-quote").textContent).toContain("line 142");
    fireEvent.change(textarea, { target: { value: "why?" } });
    await act(async () => {
      fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    });
    expect(window.roomAPI.postMessage).toHaveBeenLastCalledWith(
      "room_1",
      expect.objectContaining({ text: "why?", thread_root: 2, reply_to: 4 }),
    );
    // The room's own composer (the last one) has no quote.
    const composers = screen.getByTestId("room-view").querySelectorAll('[data-testid="room-composer"]');
    expect(within(composers[composers.length - 1]).queryByTestId("room-composer-quote")).toBeNull();

    // A reply's menu folds its thread, and so does the root's.
    fireEvent.click(within(reply).getByTestId("room-thread-collapse-parent"));
    expect(threadOf(2).getAttribute("data-open")).toBe("false");
    fireEvent.click(screen.getByTestId("room-thread-inline-root-toggle"));
    fireEvent.click(rootRow.querySelector('[data-testid="room-message-hover"] [data-testid="room-thread-collapse"]'));
    expect(threadOf(2).getAttribute("data-open")).toBe("false");
    fireEvent.click(screen.getByTestId("room-thread-inline-root-toggle"));
    const reopened = threadOf(2);
    // The end of the thread folds it; so does the rail, and the root's header.
    fireEvent.click(within(reopened).getByTestId("room-thread-inline-collapse-end"));
    expect(threadOf(2).getAttribute("data-open")).toBe("false");
    expect(threadOf(2).querySelector("textarea")).toBeNull();
    fireEvent.click(screen.getByTestId("room-thread-inline-root-toggle"));
    expect(threadOf(2).getAttribute("data-open")).toBe("true");
    fireEvent.click(within(threadOf(2)).getByTestId("room-thread-inline-rail"));
    expect(threadOf(2).getAttribute("data-open")).toBe("false");
    } finally {
      window.IntersectionObserver = realObserver;
    }
  });

  test("a long open thread: once its root goes up, the root rides on top and the room's composer writes to the thread", async () => {
    const observers = [];
    const realObserver = window.IntersectionObserver;
    window.IntersectionObserver = class {
      constructor(cb) {
        this.cb = cb;
        observers.push(this);
      }
      observe(node) {
        this.node = node;
      }
      disconnect() {}
    };
    /* jsdom lays nothing out: the transcript, the thread's field and its
       end say where they are, as a long thread scrolled through would. */
    const place = (node, rect) => {
      node.getBoundingClientRect = () => ({ left: 0, right: 600, width: 600, height: rect.bottom - rect.top, ...rect });
    };
    /* The thread reads where it is on scroll and on resize; a resize here,
       so the app's tooltips (which a scroll puts to sleep) stay as they are
       for the tests after this one. */
    const reread = () => fireEvent(window, new Event("resize"));
    const settle = () => act(async () => {
      await new Promise((r) => setTimeout(r, 40));
    });
    // Under the composer's band (the view's foot is 900, the band 160).
    const under = (row, end) => {
      place(row, { top: 800, bottom: 848 });
      place(end, { top: 862, bottom: 862 });
    };
    const above = (row, end) => {
      place(row, { top: 500, bottom: 548 });
      place(end, { top: 562, bottom: 562 });
    };
    try {
      await mountRoom(log);
      fireEvent.click(await screen.findByTestId("room-thread-inline-fold"));
      const thread = threadOf(2);
      const head = screen.getAllByTestId("room-thread-sticky-head")[0];
      const row = within(thread).getByTestId("room-thread-inline-reply-row");
      const end = within(thread).getByTestId("room-thread-inline-end");
      const band = screen.getByTestId("room-composer-band");
      const host = screen.getByTestId("room-transcript");
      place(host, { top: 0, bottom: 900 });
      const composer = () => band.querySelector('[data-testid="room-composer"] textarea');
      // Opening put the focus in the thread's field; reading on, it leaves.
      act(() => {
        document.activeElement?.blur?.();
      });
      // The root is in view: nothing rides along, the composer is the room's.
      expect(head.getAttribute("data-shown")).toBe("false");
      expect(band.getAttribute("data-thread-target")).toBeNull();
      fireEvent.change(composer(), { target: { value: "for the room" } });

      // The root reaches the top of the view (24 under the transcript's
      // top) while the thread runs past the composer.
      const rootRow = screen.getAllByTestId("room-message").find((r) => r.getAttribute("data-seq") === "2");
      place(rootRow, { top: 30, bottom: 1000 });
      under(row, end);
      reread();
      await settle();
      expect(head.getAttribute("data-shown")).toBe("false");
      expect(band.getAttribute("data-thread-target")).toBeNull();
      place(rootRow, { top: 24, bottom: 1000 });
      reread();
      await settle();
      // There it holds, as one line: who, what, how many.
      expect(head.getAttribute("data-shown")).toBe("true");
      expect(head.textContent).toContain("Codex");
      expect(head.textContent).toContain("Review done");
      expect(head.textContent).toContain("2 replies");
      // One control: the whole line folds the thread.
      expect(head.querySelectorAll("button")).toHaveLength(1);
      expect(within(head).getByTestId("room-thread-sticky-collapse").textContent).toContain("Review done");
      // The room's own composer now writes to the thread, and says so; the
      // room's draft waits, the thread's own is shown.
      expect(band.getAttribute("data-thread-target")).toBe("2");
      const line = within(band).getByTestId("room-composer-thread-line");
      expect(line.textContent).toContain("Replying in thread");
      expect(line.textContent).toContain("Review done");
      // Just which thread: no button on that line.
      expect(line.querySelector("button")).toBeNull();
      expect(composer().value).toBe("");
      expect(composer().getAttribute("placeholder")).toContain("Reply in thread");
      // The field at the thread's end steps aside: one field per thread.
      expect(within(row).getByTestId("room-thread-inline-reply-elsewhere")).toBeTruthy();
      expect(row.querySelector("textarea")).toBeNull();

      // A send from it goes into the thread.
      fireEvent.change(composer(), { target: { value: "into the thread" } });
      await act(async () => {
        fireEvent.keyDown(composer(), { key: "Enter", code: "Enter" });
      });
      expect(window.roomAPI.postMessage).toHaveBeenLastCalledWith(
        "room_1",
        expect.objectContaining({ text: "into the thread", thread_root: 2 }),
      );

      // The thread's end comes up: the composer is the room's again, with
      // the room's draft, and the thread's field is back at its end.
      above(row, end);
      reread();
      await settle();
      expect(band.getAttribute("data-thread-target")).toBeNull();
      expect(within(band).queryByTestId("room-composer-thread-line")).toBeNull();
      expect(composer().value).toBe("for the room");
      expect(row.querySelector("textarea")).not.toBeNull();
      expect(head.getAttribute("data-shown")).toBe("true");
      // Further up, the field pushes the head out with it.
      place(row, { top: 50, bottom: 98 });
      place(end, { top: 112, bottom: 112 });
      reread();
      await settle();
      expect(within(head).getByTestId("room-thread-sticky-push").style.transform).toBe("translateY(-22px)");

      // Text being typed to the thread keeps its addressee while it scrolls.
      act(() => {
        document.activeElement?.blur?.();
      });
      under(row, end);
      reread();
      await settle();
      expect(band.getAttribute("data-thread-target")).toBe("2");
      act(() => {
        composer().focus();
      });
      fireEvent.change(composer(), { target: { value: "half a thought" } });
      above(row, end);
      reread();
      await settle();
      expect(band.getAttribute("data-thread-target")).toBe("2");
      expect(composer().value).toBe("half a thought");
      act(() => {
        composer().blur();
      });
      await settle();
      expect(band.getAttribute("data-thread-target")).toBeNull();
      expect(composer().value).toBe("for the room");
      // Focused with the room's text in it, it stays the room's.
      act(() => {
        composer().focus();
      });
      under(row, end);
      reread();
      await settle();
      expect(band.getAttribute("data-thread-target")).toBeNull();
      // An empty field, focused, follows the scroll.
      fireEvent.change(composer(), { target: { value: "" } });
      above(row, end);
      reread();
      await settle();
      under(row, end);
      reread();
      await settle();
      expect(band.getAttribute("data-thread-target")).toBe("2");
      expect(composer().value).toBe("half a thought");
      act(() => {
        composer().blur();
      });

      // Typing in the thread's own field as it goes under the composer:
      // the composer takes the focus, with the same draft.
      fireEvent.change(composer(), { target: { value: "" } });
      above(row, end);
      reread();
      await settle();
      const field = row.querySelector("textarea");
      act(() => {
        field.focus();
      });
      fireEvent.change(field, { target: { value: "kept" } });
      under(row, end);
      reread();
      await settle();
      expect(band.getAttribute("data-thread-target")).toBe("2");
      expect(composer().value).toBe("kept");
      // The focus moves over on the next frame.
      await settle();
      expect(document.activeElement).toBe(composer());
      act(() => {
        composer().blur();
      });

      // The head folds the thread, its root well above the view: the room
      // drops, unseen, the part of the thread above the view (the
      // thread's top to the bar's line, 24 under the view's top), and the
      // thread folds from what is left, what is in view held in place.
      // The root's row keeps its layout while the thread folds.
      place(rootRow, { top: -500, bottom: 1000 });
      place(thread, { top: -400, bottom: 1000 });
      fireEvent.click(within(head).getByTestId("room-thread-sticky-collapse"));
      expect(threadOf(2).getAttribute("data-open")).toBe("false");
      expect(thread.getAttribute("data-moving")).toBe("true");
      expect(thread.getAttribute("data-fold-cut")).toBe("424");
      expect(rootRow.style.contentVisibility).toBe("");
      await act(async () => {
        await new Promise((r) => setTimeout(r, 600));
      });
      expect(thread.getAttribute("data-moving")).toBeNull();
      expect(thread.getAttribute("data-fold-cut")).toBeNull();
      expect(rootRow.style.contentVisibility).toBe("auto");
      expect(screen.getByTestId("room-composer-band").getAttribute("data-thread-target")).toBeNull();
    } finally {
      window.IntersectionObserver = realObserver;
    }
  });

  test("where a fold lands: the root in view stays put; at the thread's end, the room after it stays put", async () => {
    // jsdom lays nothing out: the view, the root and the thread say where
    // they are. The thread is tall, so its fold runs in motion.
    const place = (node, rect) => {
      node.getBoundingClientRect = () => ({ left: 0, right: 600, width: 600, height: rect.bottom - rect.top, ...rect });
    };
    const wait = (ms) => act(async () => {
      await new Promise((r) => setTimeout(r, ms));
    });
    await mountRoom(log);
    const host = screen.getByTestId("room-transcript");
    place(host, { top: 0, bottom: 900 });
    const rootRow = () => screen.getAllByTestId("room-message").find((r) => r.getAttribute("data-seq") === "2");
    const open = async () => {
      fireEvent.click(await screen.findByTestId("room-thread-inline-fold"));
      act(() => {
        document.activeElement?.blur?.();
      });
      await wait(400);
    };

    // 1. The root in view: folded from its own toggle, nothing above the
    //    view is dropped and the room does not scroll under it.
    await open();
    host.scrollTop = 300;
    place(rootRow(), { top: 200, bottom: 1600 });
    place(threadOf(2), { top: 260, bottom: 1600 });
    fireEvent.click(within(rootRow()).getByTestId("room-thread-inline-root-toggle"));
    expect(threadOf(2).getAttribute("data-moving")).toBe("true");
    expect(threadOf(2).getAttribute("data-fold-cut")).toBeNull();
    expect(threadOf(2).getAttribute("data-fold-hold")).toBeNull();
    expect(host.scrollTop).toBe(300);
    await wait(600);

    // 2. At the thread's end, the room after it in view (the foot at 500,
    //    over the composer): the part above the view is dropped, unseen,
    //    and the thread is held by its foot, closing from the top.
    await open();
    host.scrollTop = 0;
    place(rootRow(), { top: -900, bottom: 500 });
    place(threadOf(2), { top: -850, bottom: 500 });
    fireEvent.click(within(threadOf(2)).getByTestId("room-thread-inline-collapse-end"));
    expect(threadOf(2).getAttribute("data-moving")).toBe("true");
    expect(threadOf(2).getAttribute("data-fold-cut")).toBe("850");
    expect(threadOf(2).getAttribute("data-fold-hold")).toBe("foot");
    await wait(600);
    expect(threadOf(2).getAttribute("data-fold-hold")).toBeNull();
  });

  test("“Reply in thread” on a message with no replies opens just its field", async () => {
    await mountRoom(log);
    await screen.findByText("merge it");
    expect(threadOf(6)).toBeNull();
    const row = screen.getAllByTestId("room-message-owner").find((r) => r.textContent.includes("merge it"));
    fireEvent.mouseEnter(row);
    fireEvent.click(within(row).getByTestId("room-thread-open"));
    // Folded with nothing in it, it leaves no line behind.
    fireEvent.click(within(threadOf(6)).getByTestId("room-thread-inline-collapse-end"));
    expect(threadOf(6)).toBeNull();
    fireEvent.click(within(row).getByTestId("room-thread-open"));
    const thread = threadOf(6);
    expect(thread.getAttribute("data-open")).toBe("true");
    expect(within(thread).queryByTestId("room-thread-inline-fold")).toBeNull();
    const textarea = thread.querySelector('[data-testid="room-composer"] textarea');
    fireEvent.change(textarea, { target: { value: "first" } });
    await act(async () => {
      fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    });
    expect(window.roomAPI.postMessage).toHaveBeenLastCalledWith(
      "room_1",
      expect.objectContaining({ text: "first", thread_root: 6 }),
    );
    // With the send in it, it folds into its line.
    fireEvent.click(within(thread).getByTestId("room-thread-inline-collapse-end"));
    expect(within(threadOf(6)).getByTestId("room-thread-inline-fold").textContent).toContain("1 reply");
  });

  test("an open thread shows every reply at once; closed, what waits on the owner stays in view", async () => {
    const steps = [11, 12, 13, 15, 16, 17, 18, 19].map((seq) => msg(seq, "mem_c", `step ${seq}`, { thread_root: 10 }));
    // A poll in the middle the owner has not voted on.
    const poll = ev(14, "message.posted", { kind: "poll", text: "Which way?", mentions: [], reply_to: null, thread_root: 10, blocks: [{ type: "poll", options: ["A", "B"] }] }, "mem_c");
    const events = [ev(1, "room.created", { name: "R" }), msg(10, "mem_c", "Plan"), ...steps, poll].sort((x, y) => x.seq - y.seq);
    await mountRoom(events);
    await screen.findByTestId("room-thread-inline-fold");
    // Closed: the poll that waits on the owner is a row of its own.
    const wait = within(threadOf(10)).getByTestId("room-thread-inline-wait");
    expect(wait.textContent).toContain("Which way?");

    fireEvent.click(screen.getByTestId("room-thread-inline-fold"));
    const thread = threadOf(10);
    expect(within(thread).queryAllByText(/^step \d+$/)).toHaveLength(8);
    expect(within(thread).getByText("Which way?")).toBeTruthy();
    expect(within(thread).queryByTestId("room-thread-inline-more")).toBeNull();
    // Open, the thread has no line of its own riding along: the root's
    // header and the thread's end fold it.
    expect(within(thread).queryByTestId("room-thread-inline-fold")).toBeNull();
    expect(screen.getByTestId("room-thread-inline-root-toggle").getAttribute("aria-expanded")).toBe("true");
  });

});

describe("rooms in the side menu", () => {
  test("room rows: chat_room icon, filtered by the search, room: ids", () => {
    const onSelect = jest.fn();
    const rooms = [
      { room_id: "room_a", name: "Alpha", updated_at: 1 },
      { room_id: "room_b", name: "Beta", updated_at: 2 },
    ];
    const all = buildRoomExplorer({ rooms, relativeNow: 10, handlers: { onSelect } });
    expect(all.root).toEqual(["room:room_a", "room:room_b"]);
    expect(all.data["room:room_a"]).toMatchObject({ type: "file", entity: "room", prefix_icon: "chat_room", label: "Alpha" });
    all.data["room:room_b"].on_click();
    expect(onSelect).toHaveBeenCalledWith("room_b");
    expect(buildRoomExplorer({ rooms, query: "bet" }).root).toEqual([roomNodeId("room_b")]);
  });

  test("a room's icon is its members' avatars once they are read", () => {
    const rooms = [
      { room_id: "room_a", name: "Alpha", updated_at: 1 },
      { room_id: "room_b", name: "Beta", updated_at: 2 },
    ];
    const previews = { room_a: toMemberPreview([owner, codex, gone, codexReviewer]) };
    expect(previews.room_a.map((m) => m.member_id)).toEqual(["mem_c", "mem_cr", "mem_o"]);
    expect(Object.keys(previews.room_a[0]).sort()).toEqual(
      ["avatar", "display_name", "kind", "member_id", "presence", "role"],
    );
    const built = buildRoomExplorer({ rooms, memberPreviews: previews });
    expect(built.data["room:room_b"].prefix_render).toBeUndefined();
    render(<div>{built.data["room:room_a"].prefix_render(15)}</div>);
    expect(screen.getByTestId("room-icon-mark")).toBeInTheDocument();
    // Both agents wear their faces.
    expect(screen.getAllByTestId("room-avatar-face")).toHaveLength(2);
  });

  test("one member besides the owner shows alone; an empty room shows the owner", () => {
    const one = buildRoomExplorer({
      rooms: [{ room_id: "room_a", name: "A", updated_at: 1 }],
      memberPreviews: { room_a: toMemberPreview([owner, codex]) },
    });
    const { unmount } = render(<div>{one.data["room:room_a"].prefix_render(15)}</div>);
    expect(screen.queryByTestId("room-icon-mark")).not.toBeInTheDocument();
    expect(screen.getByTestId("room-avatar-face").getAttribute("data-seed")).toBe(memberAvatar(codex));
    expect(screen.queryByText("H")).not.toBeInTheDocument();
    unmount();
    const alone = buildRoomExplorer({
      rooms: [{ room_id: "room_a", name: "A", updated_at: 1 }],
      memberPreviews: { room_a: toMemberPreview([owner]) },
    });
    render(<div>{alone.data["room:room_a"].prefix_render(15)}</div>);
    expect(screen.getByText("H")).toBeInTheDocument();
  });

  test("member previews are read once per room activity and dropped with the room", async () => {
    let rooms = [{ room_id: "room_a", name: "A", updated_at: 1 }];
    const listMembers = jest.fn(async () => ({ members: [owner, codex] }));
    window.roomAPI = { listRooms: async () => ({ rooms }), listMembers };
    await refreshRooms();
    expect(getRoomsState().memberPreviews.room_a.map((m) => m.member_id)).toEqual(["mem_c", "mem_o"]);
    const first = getRoomsState().memberPreviews;
    await refreshRooms();
    expect(listMembers).toHaveBeenCalledTimes(1);
    expect(getRoomsState().memberPreviews).toBe(first);
    rooms = [{ ...rooms[0], updated_at: 2 }];
    await refreshRooms();
    expect(listMembers).toHaveBeenCalledTimes(2);
    rooms = [];
    await refreshRooms();
    expect(getRoomsState().memberPreviews).toEqual({});
    delete window.roomAPI;
    __resetRoomsStoreForTests();
  });

  test("the chat list's + menu makes no room: rooms live in Teams", () => {
    const base = {
      node: null,
      clipboard: null,
      chatStore: getChatsStore(),
      setChatStore: jest.fn(),
      handleStartRename: jest.fn(),
      setClipboard: jest.fn(),
      setConfirmDelete: jest.fn(),
      t: (k) => k,
    };
    /* Rooms live in Teams (#484): the chat list's menu never makes one. */
    const items = buildSideMenuContextMenuItems({ ...base, onNewRoom: jest.fn() });
    expect(items.map((i) => i.label).slice(0, 2)).toEqual([
      "context_menu.new_chat",
      "context_menu.new_folder",
    ]);
    expect(items.some((i) => i.label === "context_menu.new_chat_room")).toBe(false);
  });

  test("a room's menu: open, rename, delete", () => {
    const node = { id: "room:room_a", roomId: "room_a" };
    const onOpen = jest.fn();
    const items = buildRoomContextMenuItems({ node, onOpen, t: (k) => k });
    expect(items.filter((i) => i.label).map((i) => i.label)).toEqual([
      "rooms.open",
      "context_menu.mark_as_unread",
      "context_menu.rename",
      "context_menu.delete",
    ]);
    items[0].onClick();
    expect(onOpen).toHaveBeenCalledWith(node);
  });

  test("Mark as Unread / Read carries no icon; the other room items keep theirs", () => {
    const node = { id: "room:room_a", roomId: "room_a" };
    for (const hasUnread of [true, false]) {
      const items = buildRoomContextMenuItems({ node, hasUnread, t: (k) => k });
      const read = items.find((i) => /mark_as_/.test(i.label || ""));
      expect("icon" in read).toBe(false);
      expect(items.filter((i) => i.icon).map((i) => i.icon)).toEqual(["chat_room", "rename", "delete"]);
    }
  });

  test("#606 a room with unread offers Mark as Read, one without Mark as Unread", () => {
    const node = { id: "room:room_a", roomId: "room_a" };
    const onToggleRead = jest.fn();
    const unread = buildRoomContextMenuItems({ node, hasUnread: true, onToggleRead, t: (k) => k });
    const read = buildRoomContextMenuItems({ node, hasUnread: false, onToggleRead, t: (k) => k });
    unread.find((i) => i.label === "context_menu.mark_as_read").onClick();
    read.find((i) => i.label === "context_menu.mark_as_unread").onClick();
    expect(onToggleRead.mock.calls).toEqual([
      [node, true],
      [node, false],
    ]);
  });

  test("#606 room rows carry the unread count; the room being read shows none unless marked by hand", () => {
    const rooms = [
      { room_id: "room_a", name: "A", updated_at: 1, unread_count: 3 },
      { room_id: "room_b", name: "B", updated_at: 1, unread_count: 2 },
      { room_id: "room_c", name: "C", updated_at: 1, unread_count: 0 },
    ];
    const plain = buildRoomExplorer({ rooms, readingRoomId: "room_b" });
    expect(plain.data[roomNodeId("room_a")].unread_count).toBe(3);
    expect(plain.data[roomNodeId("room_b")].unread_count).toBe(0);
    expect(plain.data[roomNodeId("room_c")].unread_count).toBe(0);
    const marked = buildRoomExplorer({ rooms, readingRoomId: "room_b", markedUnread: { room_b: true } });
    expect(marked.data[roomNodeId("room_b")].unread_count).toBe(2);
  });
});

describe("rooms store", () => {
  afterEach(() => {
    delete window.roomAPI;
    __resetRoomsStoreForTests();
  });

  test("#606 strict consumer: a bad unread reads as read; a bad setRoomRead reply fails", () => {
    expect(parseRoomUnread({ unread_count: 2, first_unread_seq: 7 })).toEqual({ unread_count: 2, first_unread_seq: 7 });
    for (const bad of [
      { unread_count: "2", first_unread_seq: 7 },
      { unread_count: -1, first_unread_seq: 7 },
      { unread_count: 1.5, first_unread_seq: 7 },
      { unread_count: 2, first_unread_seq: null },
      { unread_count: 2, first_unread_seq: 0 },
      {},
    ]) {
      expect(parseRoomUnread(bad)).toEqual({ unread_count: 0, first_unread_seq: null });
    }
    const good = {
      room_id: "room_a",
      unread_count: 0,
      first_unread_seq: null,
      before: { unread_count: 2, first_unread_seq: 7 },
    };
    expect(parseSetRoomReadReply(good, "room_a").before).toEqual({ unread_count: 2, first_unread_seq: 7 });
    const code = (reply, id = "room_a") => {
      try {
        parseSetRoomReadReply(reply, id);
      } catch (error) {
        return error.code;
      }
      return null;
    };
    expect(code({ ...good, extra: 1 })).toBe("room_read_reply_invalid");
    expect(code({ ...good, before: { ...good.before, extra: 1 } })).toBe("room_read_reply_invalid");
    expect(code(good, "room_b")).toBe("room_read_reply_invalid");
    expect(code({ ...good, unread_count: 0, first_unread_seq: 4 })).toBe("room_read_reply_invalid");
    expect(code({ ...good, before: { unread_count: "2", first_unread_seq: 7 } })).toBe("room_read_reply_invalid");
  });

  test("#606 setRoomRead updates the list and remembers a room marked unread by hand", async () => {
    let unread = { unread_count: 0, first_unread_seq: null };
    window.roomAPI = {
      listRooms: async () => ({ rooms: [{ room_id: "room_a", name: "A", updated_at: 1, ...unread }] }),
      listMembers: async () => ({ members: [] }),
      setRoomRead: async (roomId, read) => {
        const before = unread;
        unread = read ? { unread_count: 0, first_unread_seq: null } : { unread_count: 1, first_unread_seq: 9 };
        return { room_id: roomId, ...unread, before };
      },
    };
    await refreshRooms();
    await setRoomRead("room_a", false);
    expect(getRoomsState().rooms[0]).toMatchObject({ unread_count: 1, first_unread_seq: 9 });
    expect(getRoomsState().markedUnread).toEqual({ room_a: true });
    const reply = await setRoomRead("room_a", true);
    expect(reply.before).toEqual({ unread_count: 1, first_unread_seq: 9 });
    expect(getRoomsState().rooms[0].unread_count).toBe(0);
    expect(getRoomsState().markedUnread).toEqual({});
  });

  test("the open room comes back after a restart, and only while it exists", async () => {
    const rooms = [{ room_id: "room_a", name: "A", updated_at: 1 }];
    window.roomAPI = { listRooms: async () => ({ rooms }) };
    window.localStorage.clear();
    await refreshRooms();
    openRoom("room_a");
    expect(window.localStorage.getItem("pupu.rooms.active_room_id.v1")).toBe("room_a");

    __resetRoomsStoreForTests(); // a new launch: memory gone, storage kept
    expect(getRoomsState().activeRoomId).toBeNull();
    await refreshRooms();
    expect(getRoomsState().activeRoomId).toBe("room_a");

    closeRoom(); // picking a chat
    expect(window.localStorage.getItem("pupu.rooms.active_room_id.v1")).toBeNull();
    __resetRoomsStoreForTests();
    await refreshRooms();
    expect(getRoomsState().activeRoomId).toBeNull();

    window.localStorage.setItem("pupu.rooms.active_room_id.v1", "room_gone");
    __resetRoomsStoreForTests();
    await refreshRooms();
    expect(getRoomsState().activeRoomId).toBeNull();
    expect(window.localStorage.getItem("pupu.rooms.active_room_id.v1")).toBeNull();
  });

  test("without window.roomAPI rooms are unavailable and nothing throws", async () => {
    await refreshRooms();
    expect(getRoomsState()).toMatchObject({ available: false, loaded: true, rooms: [] });
    await expect(createRoom({ name: "x" })).rejects.toMatchObject({ code: "rooms_unavailable" });
  });

  test("create opens the new room; deleting it closes it", async () => {
    let rooms = [];
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms })),
      createRoom: jest.fn(async ({ name }) => {
        const room = { room_id: "room_n", name, updated_at: 5, last_seq: 2 };
        rooms = [...rooms, room];
        return { room };
      }),
      deleteRoom: jest.fn(async (id) => {
        rooms = rooms.filter((r) => r.room_id !== id);
        return { room_id: id, deleted: true };
      }),
    };
    await createRoom({ name: "New" });
    expect(window.roomAPI.createRoom).toHaveBeenCalledWith({ name: "New" });
    expect(getRoomsState()).toMatchObject({ available: true, activeRoomId: "room_n" });
    await deleteRoom("room_n");
    expect(getRoomsState()).toMatchObject({ activeRoomId: null, rooms: [] });
  });

  test("an open room that disappears from the list is closed; order is newest first", async () => {
    let rooms = [
      { room_id: "room_a", name: "A", updated_at: 1 },
      { room_id: "room_b", name: "B", updated_at: 9 },
    ];
    window.roomAPI = { listRooms: async () => ({ rooms }) };
    await refreshRooms();
    expect(getRoomsState().rooms.map((r) => r.room_id)).toEqual(["room_b", "room_a"]);
    openRoom("room_a");
    rooms = rooms.slice(1);
    await refreshRooms();
    expect(getRoomsState().activeRoomId).toBeNull();
    openRoom("room_b");
    closeRoom();
    expect(getRoomsState().activeRoomId).toBeNull();
    expect(sortRooms([{ name: "b", updated_at: 1 }, { name: "a", updated_at: 1 }]).map((r) => r.name)).toEqual(["a", "b"]);
  });
});

describe("room members popover", () => {
  afterEach(() => {
    delete window.roomAPI;
  });

  const bridgeOn = () => jest.fn(async () => ({ enabled: true, running: true, endpoint: "http://127.0.0.1:4/agent-bridge/v1", available: true }));
  const props = { open: true, room: { room_id: "room_1", name: "R" }, invites: [], onClose: () => {}, onExited: () => {} };

  test("add an agent: a face and a name, one press creates and copies the invite, then it waits until the agent joins", async () => {
    const writeText = jest.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    window.roomAPI = {
      getBridgeStatus: bridgeOn(),
      addMember: jest.fn(async (_room, member) => ({ member: { ...member, member_id: "mem_new", status: "active" } })),
      issueInvite: jest.fn(async () => ({ invite: { expires_at: Date.now() + 600000 }, code: "pupu-inv-x", instruction: "JOIN pupu-inv-x" })),
    };
    const onChanged = jest.fn();
    const { rerender } = render(<RoomMembersPopover {...props} intent="add" onChanged={onChanged} members={[owner]} />);
    const page = await screen.findByTestId("room-members-add");
    // A name is all the owner types: no kind or platform pickers, one field.
    expect(page.querySelectorAll("input")).toHaveLength(1);
    // One row of faces to pick from, plus the shuffle.
    const faces = within(page).getAllByTestId("room-avatar-choice");
    expect(faces).toHaveLength(6);
    fireEvent.click(faces[2]);
    const create = within(page).getByTestId("room-member-create");
    expect(create.disabled).toBe(true);
    fireEvent.change(within(page).getByPlaceholderText("Name"), { target: { value: "Codex" } });
    await waitFor(() => expect(create.disabled).toBe(false));
    await act(async () => {
      fireEvent.click(create);
    });
    expect(window.roomAPI.addMember).toHaveBeenCalledWith("room_1", {
      kind: "agent",
      display_name: "Codex",
      platform: "other",
      management: "external",
      avatar: `face:${faces[2].getAttribute("data-avatar")}`,
    });
    expect(window.roomAPI.issueInvite).toHaveBeenCalledWith("room_1", "mem_new", undefined);
    // The invite goes to the clipboard; its text is never on screen.
    expect(writeText).toHaveBeenCalledWith("JOIN pupu-inv-x");
    expect(screen.queryByText(/JOIN pupu-inv-x/)).toBeNull();
    expect(screen.getByTestId("room-member-copy").textContent).toBe("Invite copied");
    expect(screen.getByTestId("room-members-waiting").textContent).toBe("Waiting for Codex to join · 10 min left");
    expect(onChanged).toHaveBeenCalled();

    // The member list catches up: still waiting while it has not paired...
    const fresh = { member_id: "mem_new", kind: "agent", role: "member", display_name: "Codex", platform: "other", status: "active", presence: "offline", last_seen_at: null };
    rerender(<RoomMembersPopover {...props} intent="add" onChanged={onChanged} members={[owner, fresh]} />);
    expect(screen.getByTestId("room-members-waiting")).toBeTruthy();
    // ...and says so the moment it joins, with the client it named.
    rerender(
      <RoomMembersPopover {...props} intent="add" onChanged={onChanged} members={[owner, { ...fresh, platform: "codex", presence: "online", last_seen_at: Date.now() }]} />,
    );
    expect(screen.getByTestId("room-member-joined").textContent).toBe("Joined. It answers an @ on its own. · Codex");
    fireEvent.click(screen.getByTestId("room-member-done"));
    expect(screen.getAllByTestId("room-member-row")).toHaveLength(1);
  });

  test("the bridge has no switch: opening turns it on, and it only shows while it is down", async () => {
    window.roomAPI = {
      getBridgeStatus: jest.fn(async () => ({ enabled: false, running: false, endpoint: null, available: true })),
      setBridgeEnabled: jest.fn(async () => ({ enabled: true, running: true, endpoint: "http://127.0.0.1:4/agent-bridge/v1", available: true })),
    };
    render(<RoomMembersPopover {...props} members={[owner, codex]} onChanged={() => {}} />);
    await waitFor(() => expect(window.roomAPI.setBridgeEnabled).toHaveBeenCalledWith(true));
    expect(window.roomAPI.setBridgeEnabled).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("room-bridge-off")).toBeNull();
    expect(screen.getByTestId("room-members-popover").querySelector('[role="switch"]')).toBeNull();
  });

  test("a bridge that will not start says so, and adding waits for it", async () => {
    window.roomAPI = {
      getBridgeStatus: jest.fn(async () => ({ enabled: false, running: false, endpoint: null, available: true })),
      setBridgeEnabled: jest.fn(async () => ({ enabled: true, running: false, endpoint: null, available: true })),
    };
    render(<RoomMembersPopover {...props} members={[owner, codex]} onChanged={() => {}} />);
    expect(await screen.findByTestId("room-bridge-off")).toBeTruthy();
    fireEvent.click(screen.getByTestId("room-member-add"));
    fireEvent.change(screen.getByPlaceholderText("Name"), { target: { value: "Codex" } });
    expect(screen.getByTestId("room-member-create").disabled).toBe(true);
  });

  test("a bridge that is already running is left alone", async () => {
    window.roomAPI = { getBridgeStatus: bridgeOn(), setBridgeEnabled: jest.fn() };
    render(<RoomMembersPopover {...props} members={[owner]} onChanged={() => {}} />);
    await waitFor(() => expect(window.roomAPI.getBridgeStatus).toHaveBeenCalled());
    expect(window.roomAPI.setBridgeEnabled).not.toHaveBeenCalled();
  });

  test("Escape and a press outside close it; a press on the members button does not", async () => {
    window.roomAPI = { getBridgeStatus: bridgeOn() };
    const onClose = jest.fn();
    render(
      <>
        <button type="button" data-testid="room-members-button">faces</button>
        <div data-testid="elsewhere">x</div>
        <RoomMembersPopover {...props} onClose={onClose} members={[owner, codex]} onChanged={() => {}} />
      </>,
    );
    await screen.findByTestId("room-members-popover");
    fireEvent.mouseDown(screen.getByTestId("room-members-button"));
    fireEvent.mouseDown(screen.getByTestId("room-member-row"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.mouseDown(screen.getByTestId("elsewhere"));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

describe("room feed sends", () => {
  afterEach(() => {
    delete window.roomAPI;
  });

  const feedApi = (postMessage) => {
    const log = [];
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [owner, codex], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
      postMessage: jest.fn(async (room, message) => postMessage(log, message)),
    };
    return log;
  };

  test("the message is pending until its event is read, then drawn from the log", async () => {
    let release;
    feedApi(
      (log, message) =>
        new Promise((resolve) => {
          release = () => {
            log.push({ ...ev(1, "message.posted", { kind: "message", text: message.text, mentions: [] }), client_message_id: message.client_message_id });
            resolve({ event: log[0] });
          };
        }),
    );
    const { result } = renderHook(() => useRoomFeed("room_1", true));
    let sent;
    act(() => {
      sent = result.current.send({ text: "hello", clientMessageId: "cm_1" });
    });
    expect(result.current.pending.map((p) => p.clientMessageId)).toEqual(["cm_1"]);
    await act(async () => {
      release();
      await sent;
    });
    expect(result.current.pending).toEqual([]);
    expect(result.current.events.map((e) => e.client_message_id)).toEqual(["cm_1"]);
  });

  test("a send Main refuses takes its row back out", async () => {
    feedApi(async () => {
      throw new Error("refused");
    });
    const { result } = renderHook(() => useRoomFeed("room_1", true));
    let error;
    await act(async () => {
      await result.current.send({ text: "hello", clientMessageId: "cm_1" }).catch((e) => {
        error = e;
      });
    });
    expect(error?.message).toBe("refused");
    expect(result.current.pending).toEqual([]);
  });
});

describe("room composer sends", () => {
  beforeAll(() => {
    // jsdom has no TextEncoder; the composer measures the draft with it.
    if (typeof global.TextEncoder === "undefined") {
      global.TextEncoder = require("util").TextEncoder;
    }
  });
  afterEach(() => {
    delete window.roomAPI;
  });

  const mount = async (postMessage) => {
    const log = [ev(1, "room.created", { name: "R" })];
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [owner, codex], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
      postMessage: jest.fn(postMessage),
    };
    const { default: RoomView } = await import("./room_view");
    const view = render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
    await screen.findByTestId("room-system-line");
    const textarea = view.container.querySelector('[data-testid="room-composer"] textarea');
    fireEvent.change(textarea, { target: { value: "hello room" } });
    return { view, textarea, log };
  };

  const ownerRows = () => screen.queryAllByTestId("room-message-owner");

  test("the composer empties in the frame the message appears", async () => {
    let release;
    const { textarea } = await mount(() => new Promise((resolve) => (release = resolve)));
    fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    expect(textarea.value).toBe("");
    expect(ownerRows()).toHaveLength(1);
    expect(ownerRows()[0].getAttribute("data-pending")).toBe("true");
    expect(ownerRows()[0].querySelector("[data-send-morph-target]").textContent.trim()).toBe("hello room");
    await act(async () => release({}));
  });

  test("the @ menu says, before mentioning, whether an agent answers on its own", async () => {
    const { textarea } = await mount(async () => ({}));
    fireEvent.change(textarea, { target: { value: "@", selectionStart: 1, selectionEnd: 1 } });
    expect(await screen.findByText("Replies on its own")).toBeTruthy();
  });

  test("a refused send withdraws the row and gives the draft back", async () => {
    const { textarea } = await mount(async () => {
      throw new Error("refused");
    });
    await act(async () => {
      fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    });
    expect(ownerRows()).toHaveLength(0);
    expect(textarea.value).toBe("hello room");
    expect(screen.getByText("refused")).toBeTruthy();
  });
});

describe("agent reach", () => {
  afterEach(() => {
    delete window.roomAPI;
  });

  const bridgeOn = () => jest.fn(async () => ({ enabled: true, running: true, endpoint: "http://127.0.0.1:4/agent-bridge/v1", available: true }));

  const live = { ...codex, member_id: "mem_live", display_name: "Live", presence: "online", last_seen_at: 5 };
  const away = { ...codex, member_id: "mem_away", display_name: "Away", presence: "offline", last_seen_at: 5 };
  const unjoined = { ...codex, member_id: "mem_new", display_name: "New", presence: "offline", last_seen_at: null };

  test("live while a waiter polls, away once it paired and stopped, unjoined before it ever paired", () => {
    expect(agentReach({ ...codex, last_seen_at: 1 })).toBe("live");
    expect(agentReach(live)).toBe("live");
    expect(agentReach(away)).toBe("away");
    // Away (#556): its session listens, an @ brings it back at once.
    expect(agentReach({ ...live, presence: "idle" })).toBe("idle");
    expect(isListening("idle")).toBe(true);
    expect(isListening("live")).toBe(true);
    expect(isListening("away")).toBe(false);
    expect(agentReach(unjoined)).toBe("unjoined");
    expect(agentReach({ ...unjoined, last_seen_at: undefined })).toBe("unjoined");
    // People, the owner included, carry no reach.
    expect(agentReach(owner)).toBeNull();
    expect(agentReach({ ...owner, role: "member", presence: "offline" })).toBeNull();
  });

  test("line-face avatars: agents get a steady face, anyone can pick another from the members panel (#556)", async () => {
    // An agent without a choice wears the face of its id; a person shows their initial.
    const { unmount } = render(<RoomAvatar member={live} size={28} dot={false} />);
    const drawn = screen.getByTestId("room-avatar-face");
    expect(drawn.getAttribute("data-seed")).toBe("mem_live");
    expect(memberAvatar(live)).toBe("mem_live");
    expect(memberAvatar(owner)).toBeNull();
    // A chosen face wins; an older emoji pick falls back to the default.
    expect(memberAvatar({ ...live, avatar: "face:mem_live#3" })).toBe("mem_live#3");
    // A pick from the earlier beam faces keeps its seed.
    expect(memberAvatar({ ...live, avatar: "beam:mem_live#3" })).toBe("mem_live#3");
    expect(memberAvatar({ ...live, avatar: "🦊" })).toBe("mem_live");
    expect(memberAvatar({ ...owner, avatar: "🦊" })).toBeNull();
    // The same seed draws the same face; another seed draws another.
    expect(lineFace("mem_live")).toEqual(lineFace("mem_live"));
    expect(lineFace("mem_live")).not.toEqual(lineFace("mem_live#1"));
    // The face is drawn in ink on its own hue.
    expect(drawn.querySelectorAll("path").length).toBeGreaterThan(2);
    unmount();

    const updateMember = jest.fn(async () => ({ member: { ...live, avatar: "face:mem_live#2" } }));
    window.roomAPI = { getBridgeStatus: bridgeOn(), updateMember };
    const onChanged = jest.fn();
    const person = { member_id: "mem_p", kind: "human", role: "member", display_name: "Pat", status: "active" };
    render(
      <RoomMembersPopover open room={{ room_id: "room_1", name: "R" }} members={[owner, live, person]} invites={[]} onChanged={onChanged} onClose={() => {}} />,
    );
    // The owner is the one looking: they are not in the list.
    expect(screen.getAllByTestId("room-member-row")).toHaveLength(2);
    expect(screen.queryByText(owner.display_name)).toBeNull();
    // A row opens that member's own page; faces are behind "Change face".
    fireEvent.click(screen.getAllByTestId("room-member-row")[0]);
    expect(screen.getByTestId("room-member-page").getAttribute("data-member-id")).toBe("mem_live");
    fireEvent.click(screen.getByTestId("room-member-change-face"));
    // A shuffle draws a new set of faces, none of the first set.
    const firstSet = screen.getAllByTestId("room-avatar-choice").map((b) => b.getAttribute("data-avatar"));
    fireEvent.click(screen.getByTestId("room-avatar-shuffle"));
    const secondSet = screen.getAllByTestId("room-avatar-choice").map((b) => b.getAttribute("data-avatar"));
    expect(secondSet).toHaveLength(AVATAR_CHOICE_COUNT);
    expect(secondSet.filter((seed) => firstSet.includes(seed))).toEqual([]);
    // Closing and reopening starts again from the first set.
    fireEvent.click(screen.getByTestId("room-member-change-face"));
    fireEvent.click(screen.getByTestId("room-member-change-face"));
    const choices = screen.getAllByTestId("room-avatar-choice");
    // Agents choose among faces only; their current one is marked.
    expect(choices).toHaveLength(AVATAR_CHOICE_COUNT);
    expect(choices.find((b) => b.getAttribute("aria-pressed") === "true").getAttribute("data-avatar")).toBe("mem_live");
    await act(async () => {
      fireEvent.click(choices.find((b) => b.getAttribute("data-avatar") === "mem_live#2"));
    });
    expect(updateMember).toHaveBeenCalledWith("room_1", "mem_live", { avatar: "face:mem_live#2" });
    expect(onChanged).toHaveBeenCalled();
    expect(screen.queryByTestId("room-avatar-choices")).toBeNull();

    // A person can also go back to their initial.
    fireEvent.click(screen.getByTestId("room-members-back"));
    fireEvent.click(screen.getAllByTestId("room-member-row")[1]);
    fireEvent.click(screen.getByTestId("room-member-change-face"));
    expect(screen.getAllByTestId("room-avatar-choice")[0].getAttribute("data-avatar")).toBe("");
    expect(screen.getAllByTestId("room-avatar-choice")).toHaveLength(AVATAR_CHOICE_COUNT + 1);
  });

  test("each agent's row says whether it answers on its own, waits for you, or has not joined", async () => {
    window.roomAPI = { getBridgeStatus: bridgeOn() };
    const invited = { ...unjoined, member_id: "mem_inv", display_name: "Invited" };
    const invites = [{ invite_id: "inv_1", member_id: "mem_inv", state: "pending", expires_at: Date.now() + 300000 }];
    render(
      <RoomMembersPopover open room={{ room_id: "room_1", name: "R" }} members={[owner, live, away, unjoined, invited]} invites={invites} onChanged={() => {}} onClose={() => {}} />,
    );
    const reaches = screen.getAllByTestId("room-member-reach");
    expect(reaches.map((el) => [el.getAttribute("data-reach"), el.textContent])).toEqual([
      ["live", "Replies on its own"],
      ["away", `Offline since ${new Date(5).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`],
      ["unjoined", "Not joined yet"],
      ["unjoined", "Invited · waiting to join"],
    ]);
    expect(screen.getAllByTestId("room-avatar-reach").map((el) => el.getAttribute("data-reach"))).toEqual(["live", "away", "unjoined", "unjoined"]);
    // No count above the list: the top bar's "n / m" says it already.
    expect(screen.queryByText(/answer on their own/)).toBeNull();
    // Being offline is a state, not a task: no warning colour on the row.
    expect(reaches[1].style.color).not.toBe("rgb(194, 122, 5)");

    // An offline agent's page leads with the one fix: a new invite.
    fireEvent.click(screen.getAllByTestId("room-member-row")[1]);
    expect(screen.getByTestId("room-member-invite").textContent).toBe("Copy a new invite");
    fireEvent.click(screen.getByTestId("room-members-back"));
    // One that answers on its own needs nothing from you.
    fireEvent.click(screen.getAllByTestId("room-member-row")[0]);
    expect(screen.queryByTestId("room-member-invite")).toBeNull();
  });

  test("removing asks once more before it removes", async () => {
    window.roomAPI = { getBridgeStatus: bridgeOn(), removeMember: jest.fn(async () => ({})) };
    render(
      <RoomMembersPopover open room={{ room_id: "room_1", name: "R" }} members={[owner, live]} invites={[]} onChanged={() => {}} onClose={() => {}} />,
    );
    fireEvent.click(screen.getByTestId("room-member-row"));
    fireEvent.click(screen.getByTestId("room-member-remove"));
    expect(window.roomAPI.removeMember).not.toHaveBeenCalled();
    expect(screen.getByTestId("room-member-remove").textContent).toBe("Remove Live? Press again");
    await act(async () => {
      fireEvent.click(screen.getByTestId("room-member-remove"));
    });
    expect(window.roomAPI.removeMember).toHaveBeenCalledWith("room_1", "mem_live");
    expect(screen.queryByTestId("room-member-page")).toBeNull();
  });
});

describe("room reactions and typing (#556 BC-005 / BC-006)", () => {
  afterEach(() => {
    delete window.roomAPI;
  });

  test("reactions replay from the log: add, repeat, remove, per member", () => {
    const r = (seq, sender, emoji, on) =>
      ev(seq, "reaction.changed", { target_seq: 2, emoji, on }, sender);
    const events = [
      ev(2, "message.posted", { kind: "message", text: "ship it?", mentions: [] }),
      r(3, "mem_c", "👍", true),
      r(4, "mem_o", "👍", true),
      r(5, "mem_c", "👀", true),
      r(6, "mem_c", "👍", false),
      r(7, "mem_o", "👍", true), // a repeat Main would not log; still harmless
      r(8, "mem_c", "👀", false),
    ];
    expect(reactionsFromEvents(events)).toEqual({ 2: [{ emoji: "👍", memberIds: ["mem_o"] }] });
    expect(reactionsFromEvents(events.slice(0, 4))).toEqual({
      2: [
        { emoji: "👍", memberIds: ["mem_c", "mem_o"] },
        { emoji: "👀", memberIds: ["mem_c"] },
      ],
    });
  });

  test("the feed polls who is typing and sends the owner's reaction as the owner", async () => {
    const log = [ev(1, "message.posted", { kind: "message", text: "hi", mentions: [] }, "mem_c")];
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [owner, codex], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      listTyping: jest.fn(async () => ({ typing: ["mem_c"] })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
      react: jest.fn(async (_room, reaction) => {
        log.push(ev(2, "reaction.changed", { target_seq: reaction.seq, emoji: reaction.emoji, on: reaction.on }));
        return { reaction: { ...reaction, changed: true } };
      }),
    };
    const { result } = renderHook(() => useRoomFeed("room_1", true));
    await act(async () => {});
    expect(result.current.typing).toEqual(["mem_c"]);
    await act(async () => {
      await result.current.react(1, "👍");
    });
    expect(window.roomAPI.react).toHaveBeenCalledWith("room_1", { seq: 1, emoji: "👍", on: true });
    expect(result.current.reactions).toEqual({ 1: [{ emoji: "👍", memberIds: ["mem_o"] }] });
  });
});

describe("room reactions and typing", () => {
  const { ReactionChips, TypingIndicator, TYPING_EXIT_MS } = require("./room_reactions");
  const { anchoredPanelPlacement } = require("../emoji/emoji_picker");
  const { Z } = require("../../BUILTIN_COMPONENTs/layer/z_layers");
  const membersById = { mem_o: owner, mem_c: codex, mem_l: { ...codex, member_id: "mem_l", display_name: "Claude builder" } };

  beforeAll(() => {
    if (typeof global.TextEncoder === "undefined") global.TextEncoder = require("util").TextEncoder;
  });
  afterEach(() => {
    delete window.roomAPI;
    window.matchMedia = undefined;
  });

  test("chips: one per emoji with its count; the owner's own is marked and toggles off", () => {
    const onToggle = jest.fn();
    render(
      <ReactionChips
        reactions={[
          { emoji: "👀", memberIds: ["mem_c", "mem_l"] },
          { emoji: "👍", memberIds: ["mem_c", "mem_o"] },
        ]}
        ownerId="mem_o"
        membersById={membersById}
        onToggle={onToggle}
      />,
    );
    const chips = screen.getAllByTestId("room-reaction");
    expect(chips.map((c) => [c.getAttribute("data-emoji"), c.textContent.replace(/\D/g, ""), c.getAttribute("data-mine")])).toEqual([
      ["👀", "2", "false"],
      ["👍", "2", "true"],
    ]);
    // Who reacted, the owner as "you".
    expect(chips[0].getAttribute("aria-label")).toBe("👀 2 · Codex, Claude builder");
    expect(chips[1].getAttribute("aria-label")).toBe("👍 2 · Codex, You");
    fireEvent.click(chips[1]);
    expect(onToggle).toHaveBeenLastCalledWith("👍", false);
    fireEvent.click(chips[0]);
    expect(onToggle).toHaveBeenLastCalledWith("👀", true);
  });

  test("a chip's hint lists who reacted: avatar, name and their reactions, the chip's emoji first", () => {
    const { reactionPeople } = require("./room_reactions");
    const reactions = [
      { emoji: "👀", memberIds: ["mem_c", "mem_l"] },
      { emoji: "👍", memberIds: ["mem_l", "mem_o"] },
    ];
    // Pure order: those who chose the emoji first, the rest dimmed.
    expect(
      reactionPeople({ reactions, emoji: "👍", ownerId: "mem_o", membersById, you: "You" }).map((p) => [
        p.id, p.name, p.emojis.join(""), p.dim,
      ]),
    ).toEqual([
      ["mem_l", "Claude builder", "👀👍", false],
      ["mem_o", "You", "👍", false],
      ["mem_c", "Codex", "👀", true],
    ]);

    jest.useFakeTimers();
    try {
      render(<ReactionChips reactions={reactions} ownerId="mem_o" membersById={membersById} onToggle={() => {}} />);
      const chip = screen.getAllByTestId("room-reaction").find((c) => c.getAttribute("data-emoji") === "👀");
      // The app's tooltip, not the system's.
      expect(chip.getAttribute("title")).toBeNull();
      expect(screen.queryByTestId("room-people-hint")).toBeNull();
      fireEvent.mouseEnter(chip.parentElement);
      act(() => { jest.advanceTimersByTime(200); });
      const rows = screen.getAllByTestId("room-people-hint-row");
      expect(rows.map((r) => [r.getAttribute("data-member-id"), r.getAttribute("data-dim")])).toEqual([
        ["mem_c", null],
        ["mem_l", null],
        ["mem_o", "true"],
      ]);
      expect(rows[0].textContent).toContain("Codex");
      expect(rows[2].textContent).toContain("You");
      // Each row: the avatar, then the name, then that person's reactions.
      expect(rows[1].querySelectorAll("[data-fluent-emoji]")).toHaveLength(2);
    } finally {
      jest.useRealTimers();
    }
  });

  test("a long reaction list stops at ten rows and counts the rest", () => {
    const many = Array.from({ length: 13 }, (_, i) => ({ ...codex, member_id: `mem_${i}`, display_name: `Agent ${i}` }));
    const byId = Object.fromEntries(many.map((m) => [m.member_id, m]));
    jest.useFakeTimers();
    try {
      render(
        <ReactionChips
          reactions={[{ emoji: "👀", memberIds: many.map((m) => m.member_id) }]}
          ownerId="mem_o"
          membersById={byId}
          onToggle={() => {}}
        />,
      );
      fireEvent.mouseEnter(screen.getByTestId("room-reaction").parentElement);
      act(() => { jest.advanceTimersByTime(200); });
      expect(screen.getAllByTestId("room-people-hint-row")).toHaveLength(10);
      expect(screen.getByTestId("room-people-hint-more").textContent).toBe("+3 more");
    } finally {
      jest.useRealTimers();
    }
  });

  test("hover actions name themselves in the app's tooltip, only while they are shown", () => {
    const { QuoteButton } = require("./room_quote");
    const { ThreadReplyButton } = require("./room_thread_inline");
    const { ReactionAddButton } = require("./room_reactions");
    jest.useFakeTimers();
    try {
      const cases = [
        [(v) => <QuoteButton visible={v} onQuote={() => {}} />, "room-quote-add", "Quote"],
        [(v) => <ReactionAddButton visible={v} open={false} onOpen={() => {}} />, "room-reaction-add", "Add a reaction"],
        [(v) => <ThreadReplyButton visible={v} onOpen={() => {}} />, "room-thread-open", "Reply in thread"],
      ];
      for (const [make, id, label] of cases) {
        const { rerender, unmount } = render(make(false));
        const button = screen.getByTestId(id);
        expect(button.getAttribute("title")).toBeNull();
        expect(button.getAttribute("aria-label")).toBe(label);
        // Hidden: the hint lets the pointer through and says nothing.
        expect(button.parentElement.style.pointerEvents).toBe("none");
        fireEvent.mouseEnter(button.parentElement);
        act(() => { jest.advanceTimersByTime(200); });
        expect(document.querySelector('[role="tooltip"]')).toBeNull();
        fireEvent.mouseLeave(button.parentElement);
        rerender(make(true));
        fireEvent.mouseEnter(button.parentElement);
        act(() => { jest.advanceTimersByTime(200); });
        // jsdom measures nothing, so the bubble stays "not ready"; it is there.
        expect(document.querySelector('[role="tooltip"]').textContent).toBe(label);
        fireEvent.mouseLeave(button.parentElement);
        act(() => { jest.advanceTimersByTime(200); });
        unmount();
      }
      // The add action says nothing while its picker is open.
      render(<ReactionAddButton visible open onOpen={() => {}} />);
      fireEvent.mouseEnter(screen.getByTestId("room-reaction-add").parentElement);
      act(() => { jest.advanceTimersByTime(200); });
      expect(document.querySelector('[role="tooltip"]')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("typing: avatar, dots and '… is typing'; several overlap; the owner never shows; it rises in and fades out", () => {
    jest.useFakeTimers();
    const { rerender } = render(<TypingIndicator memberIds={["mem_o"]} ownerId="mem_o" membersById={membersById} />);
    expect(screen.queryByTestId("room-typing")).toBeNull();

    rerender(<TypingIndicator memberIds={["mem_c"]} ownerId="mem_o" membersById={membersById} />);
    const row = screen.getByTestId("room-typing");
    expect(row.getAttribute("aria-label")).toBe("Codex is typing");
    expect(row.textContent).toContain("Codex is typing");
    expect(row.textContent).not.toContain("keyframes");
    expect(row.style.animation).toContain("pupu-room-typing-in");
    expect(screen.getAllByTestId("room-typing-dot")[0].style.animation).toContain("pupu-room-typing-dot");

    // Stopping fades the row out before it leaves.
    rerender(<TypingIndicator memberIds={[]} ownerId="mem_o" membersById={membersById} />);
    expect(screen.getByTestId("room-typing").getAttribute("data-leaving")).toBe("true");
    expect(screen.getByTestId("room-typing").style.opacity).toBe("0");
    act(() => {
      jest.advanceTimersByTime(TYPING_EXIT_MS);
    });
    expect(screen.queryByTestId("room-typing")).toBeNull();
    jest.useRealTimers();

    rerender(<TypingIndicator memberIds={["mem_c", "mem_l"]} ownerId="mem_o" membersById={membersById} />);
    expect(screen.getByTestId("room-typing").getAttribute("aria-label")).toBe("Codex, Claude builder are typing");
    expect(screen.getByTestId("room-typing").textContent).toContain("Codex, Claude builder");
  });

  test("typing dots hold still under reduced motion", () => {
    window.matchMedia = jest.fn().mockReturnValue({ matches: true, addEventListener: jest.fn(), removeEventListener: jest.fn() });
    render(<TypingIndicator memberIds={["mem_c"]} ownerId="mem_o" membersById={membersById} />);
    expect(screen.getAllByTestId("room-typing-dot").every((d) => d.style.animation === "none")).toBe(true);
  });

  test("a picker opened from a bubble sits above it at the popover layer, or below when there is no room", () => {
    const view = { width: 1280, height: 800 };
    const above = anchoredPanelPlacement({ left: 600, right: 626, top: 500, bottom: 526 }, "left", view);
    expect(above).toMatchObject({ position: "fixed", left: 600, bottom: 308, zIndex: Z.POPOVER, transformOrigin: "left bottom" });
    const below = anchoredPanelPlacement({ left: 1250, right: 1276, top: 100, bottom: 126 }, "right", view);
    expect(below.top).toBe(134);
    expect(below.left + 8 + 40 + 7 + 8 * 34 + 8).toBeLessThanOrEqual(1280 - 12);
    expect(below.transformOrigin).toBe("right top");
  });

  const mountRoom = async ({ react, extra = [], members = null }) => {
    const log = [
      ev(1, "room.created", { name: "R" }),
      ev(2, "message.posted", { kind: "message", text: "Reviewing now", mentions: [] }, "mem_c"),
      ev(3, "reaction.changed", { target_seq: 2, emoji: "👍", on: true }, "mem_l"),
      ...extra,
    ];
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: members || [owner, codex, membersById.mem_l], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      listTyping: jest.fn(async () => ({ typing: ["mem_c"] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
      postMessage: jest.fn(async () => ({})),
      react: jest.fn(async (room, reaction) => react(log, reaction)),
    };
    const { default: RoomView } = await import("./room_view");
    render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
    await screen.findAllByTestId("room-reaction");
    return log;
  };

  test("in a room: chips under the bubble, the picker adds one, a chip toggles, typing shows at the foot", async () => {
    await mountRoom({
      react: (log, { seq, emoji, on }) => {
        log.push(ev(log.length + 1, "reaction.changed", { target_seq: seq, emoji, on }, "mem_o"));
        return {};
      },
    });
    expect(await screen.findByTestId("room-typing")).toBeTruthy();
    const row = screen.getByTestId("room-message");
    expect(row.querySelector('[data-testid="room-reaction"]').getAttribute("data-emoji")).toBe("👍");

    // The add action is in the row's floating action card (#484), not on
    // the chips' row; the card shows on hover.
    const add = screen.getByTestId("room-reaction-add");
    const card = add.parentElement.parentElement;
    expect(card.getAttribute("data-testid")).toBe("room-message-actions");
    expect(card.style.opacity).toBe("0");
    fireEvent.mouseEnter(row.querySelector('[data-testid="room-message-hover"]'));
    expect(card.style.opacity).toBe("1");
    fireEvent.click(add);
    const picker = await screen.findByTestId("emoji-picker");
    // A body portal, not clipped by the scrolling transcript.
    expect(picker.parentElement).toBe(document.body);
    expect(picker.style.position).toBe("fixed");
    const cell = picker.querySelector('[data-testid="emoji-cell"]');
    const glyph = "😀";
    expect(cell.getAttribute("aria-label")).toMatch(/grinning face/i);
    await act(async () => {
      fireEvent.click(cell);
    });
    expect(window.roomAPI.react).toHaveBeenLastCalledWith("room_1", { seq: 2, emoji: glyph, on: true });
    await screen.findByText((_, el) => el?.getAttribute?.("data-emoji") === glyph && el.getAttribute("data-mine") === "true");

    await act(async () => {
      fireEvent.click(screen.getAllByTestId("room-reaction").find((c) => c.getAttribute("data-emoji") === "👍"));
    });
    expect(window.roomAPI.react).toHaveBeenLastCalledWith("room_1", { seq: 2, emoji: "👍", on: true });
  });

  test("under your own message the reactions mirror an agent's: first emoji at the right", async () => {
    await mountRoom({
      react: () => ({}),
      extra: [
        ev(4, "message.posted", { kind: "message", text: "Mine", mentions: ["mem_c", "mem_l"] }, "mem_o"),
        ev(5, "reaction.changed", { target_seq: 4, emoji: "👀", on: true }, "mem_c"),
        ev(6, "reaction.changed", { target_seq: 4, emoji: "👍", on: true }, "mem_l"),
      ],
    });
    await screen.findByText("Mine");
    const mine = screen.getByTestId("room-message-owner");
    const row = mine.querySelector('[data-testid="room-reactions"]');
    expect(row.style.flexDirection).toBe("row-reverse");
    const order = [...row.children].map((el) =>
      el.querySelector('[data-testid="room-reaction"]')?.getAttribute("data-emoji") || "?",
    );
    // DOM order; row-reverse draws it right to left. The hover actions are
    // not on this row any more: they float in the action card (#484).
    expect(order).toEqual(["👀", "👍"]);
    // An agent's row runs left to right, the add action last.
    const theirs = screen.getAllByTestId("room-message")[0].querySelector('[data-testid="room-reactions"]');
    expect(theirs.style.flexDirection).toBe("row");
    // No per-agent read line under the bubble.
    expect(mine.textContent).not.toMatch(/read|offline/i);
  });

  test("the hover actions float in a card over the row and take no room between messages (#484)", async () => {
    await mountRoom({
      react: () => ({}),
      extra: [
        ev(4, "message.posted", { kind: "message", text: "No reactions yet", mentions: [] }, "mem_c"),
        ev(5, "message.posted", { kind: "message", text: "Mine", mentions: [] }, "mem_o"),
      ],
    });
    await screen.findByText("Mine");
    const member = screen.getAllByTestId("room-message").find((r) => r.textContent.includes("No reactions yet"));
    const card = member.querySelector('[data-testid="room-message-actions"]');
    // Out of the flow: a rail as tall as the row at its right edge, and the
    // card sticks along it below the top bar, so a long message read from
    // its middle still shows its actions (at the scroller's top padding).
    const rail = card.parentElement;
    expect(rail.getAttribute("data-testid")).toBe("room-message-actions-rail");
    expect(rail.style.position).toBe("absolute");
    expect(rail.style.top).toBe("0px");
    expect(rail.style.bottom).toBe("0px");
    expect(rail.style.right).toBe("0px");
    expect(rail.style.pointerEvents).toBe("none");
    // The message is the hover area, not a thread under it (#484).
    const area = member.querySelector('[data-testid="room-message-hover"]');
    expect(rail.parentElement).toBe(area);
    expect(area.style.position).toBe("relative");
    expect(card.getAttribute("data-side")).toBe("end");
    expect(card.style.position).toBe("sticky");
    expect(card.style.top).toBe("0px");
    // The old line of its own under the text is gone.
    expect(member.querySelector('[data-testid="room-member-actions"]')).toBeNull();
    // Quote, react, thread, in that order, and bigger than a chip.
    const ids = [...card.querySelectorAll("button")].map((b) => b.getAttribute("data-testid"));
    expect(ids).toEqual(["room-quote-add", "room-reaction-add", "room-thread-open"]);
    const add = member.querySelector('[data-testid="room-reaction-add"]');
    expect(add.style.width).toBe("28px");
    expect(add.style.height).toBe("28px");
    // Concentric corners: the card's radius is a button's plus the ring
    // between them (border + padding).
    const ring = parseFloat(card.style.borderWidth || card.style.border) + parseFloat(card.style.padding);
    expect(parseFloat(card.style.borderRadius)).toBe(parseFloat(add.style.borderRadius) + ring);
    // Hidden until the row is hovered.
    expect(card.style.opacity).toBe("0");
    expect(card.style.pointerEvents).toBe("none");
    // The hover area is the whole line, not just the text.
    expect(area.style.maxWidth).toBe("");
    fireEvent.mouseEnter(area);
    expect(card.style.opacity).toBe("1");
    expect(card.style.pointerEvents).toBe("auto");

    // Your own: just left of the bubble, level with its top.
    const mine = screen.getByTestId("room-message-owner");
    const ownerCard = mine.querySelector('[data-testid="room-message-actions"]');
    expect(ownerCard.getAttribute("data-side")).toBe("start");
    expect(ownerCard.parentElement.style.right).toBe("calc(100% + 8px)");
    expect(ownerCard.parentElement.parentElement.querySelector('[data-send-morph-target="true"]')).not.toBeNull();
    // The line under the bubble holds only the time now; no read list.
    const meta = mine.querySelector('[data-testid="room-owner-meta"]');
    expect(meta.querySelector("button")).toBeNull();
    expect(meta.textContent).toMatch(/\d/);
    expect(meta.textContent).not.toMatch(/read|offline/i);
    expect(meta.style.opacity).toBe("0");
    fireEvent.mouseEnter(mine.querySelector('[data-testid="room-message-hover"]'));
    expect(meta.style.opacity).toBe("1");
    expect(ownerCard.style.opacity).toBe("1");
    expect(meta.parentElement.style.justifyContent).toBe("flex-end");
    // The line under the bubble does not set the bubble's width.
    expect(mine.style.alignItems).toBe("flex-end");
    expect(mine.querySelector('[data-send-morph-target="true"]').parentElement.style.maxWidth).toBe("78%");
  });

  test("the members chip groups who is online in colour, greys the rest, and counts both (#556)", async () => {
    const offline = { ...codex, member_id: "mem_off", display_name: "Off", presence: "offline", last_seen_at: 5 };
    await mountRoom({ react: () => ({}), members: [offline, owner, codex] });
    await screen.findByTestId("room-members-button");
    const faces = screen.getAllByTestId("room-chip-avatar");
    // The owner is not on the chip: whoever sees it is online.
    expect(faces.map((f) => f.getAttribute("data-online"))).toEqual(["true", "false"]);
    expect(faces[1].style.filter).toBe("grayscale(1)");
    // Grey, not see-through.
    expect(faces[1].style.opacity).toBe("");
    expect(faces[0].style.filter).toBe("none");
    // No presence dots on the chip.
    expect(screen.getByTestId("room-members-button").querySelector('[data-testid="room-avatar-reach"]')).toBeNull();
    expect(screen.getByTestId("room-chip-counts").textContent).toBe("1 / 2");
  });

  test("with nobody but the owner the chip is a plus that opens the add form", async () => {
    await mountRoom({ react: () => ({}), members: [owner] });
    const button = await screen.findByTestId("room-members-button");
    expect(screen.getByTestId("room-chip-add")).toBeInTheDocument();
    expect(screen.queryByTestId("room-chip-counts")).toBeNull();
    expect(button.getAttribute("aria-label")).toBe("Add a member");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(await screen.findByTestId("room-members-add")).toBeInTheDocument();
  });

  test("a presence dot is solid green when live and a hollow ring otherwise", () => {
    const { rerender } = render(<RoomAvatar member={codex} size={30} />);
    const dot = () => screen.getByTestId("room-avatar-reach");
    expect(dot().getAttribute("data-reach")).toBe("live");
    expect(dot().style.border).not.toMatch(/solid/);
    rerender(<RoomAvatar member={{ ...codex, presence: "offline", last_seen_at: 5 }} size={30} />);
    expect(dot().getAttribute("data-reach")).toBe("away");
    expect(dot().style.border).toMatch(/^2px solid/);
  });

  test("a reaction Main refuses says why", async () => {
    await mountRoom({
      react: () => {
        const error = new Error("cap");
        error.code = "too_many_reactions";
        throw error;
      },
    });
    await act(async () => {
      fireEvent.click(screen.getByTestId("room-reaction"));
    });
    expect((await screen.findByTestId("room-react-error")).textContent).toBe("A message takes at most 12 reactions from you.");
  });
});

describe("who answers: claims, nobody yet, agent runs and start reports (#556 BC-007)", () => {
  const claude = { ...codex, member_id: "mem_l", display_name: "Claude" };
  const msg = (seq, sender, text, extra = {}, at) =>
    ev(seq, "message.posted", { kind: "message", text, reply_to: null, mentions: [], ...extra }, sender, at);

  beforeAll(() => {
    if (typeof global.TextEncoder === "undefined") global.TextEncoder = require("util").TextEncoder;
  });
  afterEach(() => {
    delete window.roomAPI;
  });

  test("claims replay from the log: held, working on a start report, done on the reply; a release drops it", () => {
    const { claims, answered } = claimsFromEvents([
      msg(1, "mem_o", "anyone?"),
      ev(2, "claim.changed", { target_seq: 1, holder_member_id: "mem_c", on: true }, "mem_c"),
      msg(3, "mem_c", "plan", { kind: "status", reply_to: 1 }, "mem_c"),
      msg(4, "mem_o", "second"),
      ev(5, "claim.changed", { target_seq: 4, holder_member_id: "mem_l", on: true }, "mem_l"),
      // Someone else's reply moves nothing.
      msg(6, "mem_c", "fyi", { reply_to: 4 }, "mem_c"),
      msg(7, "mem_o", "third"),
      ev(8, "claim.changed", { target_seq: 7, holder_member_id: "mem_c", on: true }, "mem_c"),
      ev(9, "claim.changed", { target_seq: 7, holder_member_id: "mem_c", on: false, reason: "expired" }, "mem_c"),
    ]);
    expect(claims).toEqual({ 1: { holderId: "mem_c", state: "working" }, 4: { holderId: "mem_l", state: "held" } });
    expect(answered).toEqual({ 1: true, 4: true });
    const done = claimsFromEvents([
      ev(2, "claim.changed", { target_seq: 1, holder_member_id: "mem_c", on: true }, "mem_c"),
      msg(3, "mem_c", "done", { reply_to: 1 }, "mem_c"),
    ]).claims;
    expect(done[1].state).toBe("done");
  });

  test("claimable: the owner's plain message to nobody or to every agent; not one naming some", () => {
    const members = [owner, codex, claude];
    const item = (mentions, extra = {}) => ({ type: "message", isOwner: true, kind: "message", mentions, ...extra });
    expect(isClaimableItem(item([]), members)).toBe(true);
    expect(isClaimableItem(item(["mem_c", "mem_l"]), members)).toBe(true);
    expect(isClaimableItem(item(["mem_c"]), members)).toBe(false);
    expect(isClaimableItem(item([], { isOwner: false }), members)).toBe(false);
    expect(isClaimableItem(item([], { kind: "status" }), members)).toBe(false);
    // With one agent, an @ of it names it: no claim.
    expect(isClaimableItem(item(["mem_c"]), [owner, codex])).toBe(false);
  });

  test("a long run of agent messages draws no system line", () => {
    const events = [msg(1, "mem_o", "discuss")];
    for (let i = 0; i < 12; i += 1) {
      events.push(msg(2 + i, i % 2 ? "mem_l" : "mem_c", `m${i}`));
    }
    const items = buildTranscript({ t, members: [owner, codex, claude], events });
    expect(items.filter((i) => i.type === "system")).toHaveLength(0);
  });

  const mount = async ({ log, members, readCursors = {} }) => {
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members, read_cursors: readCursors })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      listTyping: jest.fn(async () => ({ typing: [] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
      postMessage: jest.fn(async () => ({})),
      react: jest.fn(async () => ({})),
    };
    const { default: RoomView } = await import("./room_view");
    render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
  };

  test("a claimed owner message shows no line about who took it: the agent's reactions say it", async () => {
    const now = Date.now();
    await mount({
      members: [owner, codex, claude],
      log: [
        msg(1, "mem_o", "who looks at the build?", {}, now),
        ev(2, "claim.changed", { target_seq: 1, holder_member_id: "mem_c", on: true }, "mem_c", now),
        msg(3, "mem_o", "and the docs?", {}, now),
        ev(4, "claim.changed", { target_seq: 3, holder_member_id: "mem_l", on: true }, "mem_l", now),
        msg(5, "mem_l", "1. read 2. fix", { kind: "status", reply_to: 3 }, now),
      ],
    });
    await screen.findByText("and the docs?");
    expect(screen.queryByTestId("room-claim")).toBeNull();
    expect(screen.queryByText(/took this|is on it/)).toBeNull();
    expect(screen.queryByTestId("room-no-taker")).toBeNull();
  });

  test("nothing lists agents under an owner message: no nobody-online prompt, no hand-to buttons, even with every agent offline", async () => {
    jest.useFakeTimers();
    try {
      const away = { ...codex, presence: "offline", last_seen_at: 5 };
      const awayToo = { ...claude, presence: "offline", last_seen_at: 5 };
      await mount({ members: [owner, away, awayToo], readCursors: { mem_c: 1 }, log: [msg(1, "mem_o", "anyone?", {}, Date.now())] });
      await act(async () => {
        await Promise.resolve();
      });
      await screen.findByText("anyone?");
      await act(async () => {
        jest.advanceTimersByTime(60 * 1000);
      });
      expect(screen.queryByTestId("room-no-taker")).toBeNull();
      expect(screen.queryByText(/Hand to/)).toBeNull();
      expect(screen.queryByText(/No agent in the room is online/)).toBeNull();
      expect(screen.queryByText(/read by/)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  test("a start report is small, labelled, and two lines until opened", async () => {
    const long = "1. read the migration plan\n2. port the build\n3. run the tests\nabout 20 minutes";
    await mount({
      members: [owner, codex],
      log: [msg(1, "mem_c", long, { kind: "status" }, Date.now())],
    });
    const text = await screen.findByTestId("room-status-text");
    expect(text.style.fontSize).toBe("13px");
    expect(text.firstChild.style.WebkitLineClamp).toBe("2");
    fireEvent.click(within(text).getByTestId("room-status-toggle"));
    expect(text.firstChild.style.WebkitLineClamp || "").toBe("");
    expect(screen.getByTestId("room-message").textContent).toMatch(/Starting/);
  });

  test("a live status shows its blocks and, once edited, the latest state marked edited (BC-010)", async () => {
    const plan = [{ type: "checklist", title: "Plan", items: [{ text: "Read", state: "done" }, { text: "Fix", state: "doing" }] }];
    await mount({
      members: [owner, codex],
      log: [
        msg(1, "mem_c", "On it", { kind: "status", blocks: plan }, Date.now()),
        ev(2, "message.edited", { target_seq: 1, text: "On it", blocks: [...plan, { type: "progress", label: "Tests", done: 5, total: 8 }] }, "mem_c", Date.now()),
      ],
    });
    const row = await screen.findByTestId("room-message");
    expect(within(row).getByTestId("message-block-checklist")).toBeTruthy();
    expect(within(row).getByText("5 / 8")).toBeTruthy();
    expect(within(row).getByTestId("room-message-edited")).toBeTruthy();
    // One row: the edit is not a message of its own.
    expect(screen.getAllByTestId("room-message")).toHaveLength(1);
  });
});

describe("mention chips follow who was notified (#556)", () => {
  const chips = (container) => [...container.querySelectorAll("span[style]")].filter((el) => el.style.borderRadius).map((el) => el.textContent);

  test("a bare name of a mentioned member is highlighted; one never named gets an @ in front", () => {
    const { container, unmount } = render(<RoomRichText text="Code Owner，请补充进度" mentionNames={["Code Owner"]} />);
    expect(chips(container)).toEqual(["Code Owner"]);
    expect(container.querySelector('[data-mention-lead="true"]')).toBeNull();
    unmount();
    const lead = render(<RoomRichText text="请补充进度" mentionNames={["Code Owner", "Hao"]} quietNames={["Hao"]} />);
    expect(chips(lead.container)).toEqual(["@Code Owner"]);
    expect(lead.container.querySelector('[data-mention-lead="true"]').textContent).toBe("@Code Owner");
    expect(lead.container.textContent).toBe("@Code Owner请补充进度");
  });

  test("an @Name of someone the message did not mention stays plain", () => {
    const { container } = render(<RoomRichText text="我已在消息 48 直接 @Code Owner" mentionNames={["Hao"]} quietNames={["Hao"]} />);
    expect(chips(container)).toEqual([]);
    expect(container.textContent).toBe("我已在消息 48 直接 @Code Owner");
  });

  test("an @all covers everyone it mentioned", () => {
    const { container } = render(<RoomRichText text="@all go" mentionNames={["Codex", "Claude"]} />);
    expect(chips(container)).toEqual(["@all"]);
  });
});

describe("room messages are Markdown (#484)", () => {
  const chips = (container) => [...container.querySelectorAll("span[style]")].filter((el) => el.style.borderRadius).map((el) => el.textContent);

  test("a table renders as a table, with mention chips in its cells", () => {
    const text = "@Codex 结果如下\n\n| 项 | 状态 |\n| --- | --- |\n| 构建 | 通过 |\n| Codex | 待办 |";
    const { container } = render(<RoomMarkdown text={text} mentionNames={["Codex"]} />);
    const table = container.querySelector("table");
    expect(table).not.toBeNull();
    expect([...table.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["项", "状态"]);
    expect(container.textContent).not.toContain("|");
    expect(chips(container)).toEqual(["@Codex"]);
  });

  test("single newlines stay line breaks; code keeps its text verbatim", () => {
    const { container } = render(<RoomMarkdown text={"第一行\n第二行 `@Codex`"} mentionNames={["Codex"]} />);
    expect(container.querySelector("br")).not.toBeNull();
    expect(container.querySelector("code").textContent).toBe("@Codex");
    expect(chips(container)).toEqual([]);
  });

  test("links never navigate the app: web links open outside, a local file opens in its app", () => {
    const text =
      "[网页](https://example.com/a) 和 [文稿](/Users/red/Desktop/RS.docx) 和 [相对](out/a.pdf) 和 [锚点](#x)";
    const { container } = render(<RoomMarkdown text={text} />);
    const web = [...container.querySelectorAll("a[href]")];
    expect(web.map((a) => [a.getAttribute("href"), a.getAttribute("target")])).toEqual([["https://example.com/a", "_blank"]]);
    const files = [...container.querySelectorAll('[data-local-file-link="open"]')];
    expect(files.map((el) => [el.textContent, el.getAttribute("title"), el.getAttribute("href")])).toEqual([
      ["文稿", "/Users/red/Desktop/RS.docx", null],
    ]);
    const relative = [...container.querySelectorAll('[data-local-file-link="inert"]')];
    expect(relative.map((el) => [el.textContent, el.getAttribute("title")])).toEqual([["相对", "out/a.pdf"]]);
    const inert = [...container.querySelectorAll('[data-room-link="inert"]')];
    expect(inert.map((el) => [el.textContent, el.getAttribute("title")])).toEqual([["锚点", "#x"]]);
  });

  test("an unnamed mentioned member leads the text, on its own line before a block", () => {
    const inline = render(<RoomMarkdown text="请补充进度" mentionNames={["Code Owner"]} />);
    expect(chips(inline.container)).toEqual(["@Code Owner"]);
    expect(inline.container.textContent.trim()).toBe("@Code Owner 请补充进度");
    inline.unmount();
    const block = render(<RoomMarkdown text={"| a |\n| - |\n| 1 |"} mentionNames={["Code Owner"]} />);
    expect(chips(block.container)).toEqual(["@Code Owner"]);
    expect(block.container.querySelector("table")).not.toBeNull();
  });
});

describe("onboarding checklist and away (#556 BC-008)", () => {
  afterEach(() => {
    delete window.roomAPI;
  });
  const agent = { ...codex, member_id: "mem_a", display_name: "Agent", presence: "idle", last_seen_at: 5 };

  test("an @ is answered when the agent replies to an owner message that mentions it", () => {
    const msg = (seq, sender, extra) => ev(seq, "message.posted", { kind: "message", text: "x", mentions: [], reply_to: null, ...extra }, sender);
    expect(
      answeredMentionsFromEvents(
        [
          msg(1, "mem_o", { mentions: ["mem_a"] }),
          msg(2, "mem_b", { reply_to: 1 }), // not mentioned
          msg(3, "mem_o", {}),
          msg(4, "mem_c", { reply_to: 3 }), // replied to a message without its @
          msg(5, "mem_a", { reply_to: 1 }),
        ],
        "mem_o",
      ),
    ).toEqual({ mem_a: true });
  });

  test("checks: PuPu ticks what it saw, the agent what it reports", () => {
    const none = onboardingChecks({ member: { ...agent, last_seen_at: null } });
    expect(none.map((k) => [k.id, k.by, k.done])).toEqual([
      ["paired", "pupu", false],
      ["listening", "pupu", false],
      ["skill_saved", "agent", false],
      ["wake", "pupu", false],
      ["answered", "pupu", false],
    ]);
    const all = onboardingChecks({
      member: agent,
      steps: { listening: { value: "yes", by: "pupu" }, skill_saved: { value: "v1", by: "agent" }, wake: { value: "codex", by: "pupu" } },
      answered: true,
    });
    expect(all.every((k) => k.done)).toBe(true);
    expect(all.find((k) => k.id === "skill_saved").value).toBe("v1");
    expect(all.find((k) => k.id === "wake").value).toBe("codex");
  });

  test("a client PuPu can wake needs its wake registered; a reported login-item answer does not stand in (#655)", () => {
    // Paired again: the recipe is gone, the old "declined" is still there.
    const repaired = onboardingChecks({
      member: agent,
      steps: { listening: { value: "yes", by: "pupu" }, skill_saved: { value: "v1", by: "agent" }, login_item: { value: "declined", by: "agent" } },
      answered: true,
    });
    expect(repaired.map((k) => k.id)).not.toContain("login_item");
    expect(repaired.find((k) => k.id === "wake")).toMatchObject({ done: false, warn: true, by: "pupu" });
    expect(repaired.every((k) => k.done)).toBe(false);
    // A client PuPu cannot wake keeps the login-item question.
    const cursor = onboardingChecks({ member: { ...agent, platform: "cursor" }, steps: { login_item: { value: "installed", by: "agent" } } });
    expect(cursor.map((k) => k.id)).toEqual(["paired", "listening", "skill_saved", "login_item", "answered"]);
    expect(cursor.find((k) => k.id === "login_item").done).toBe(true);
    // A recipe PuPu holds counts whatever the platform says.
    const unknown = onboardingChecks({ member: { ...agent, platform: null }, steps: { wake: { value: "claude-code", by: "pupu" } } });
    expect(unknown.find((k) => k.id === "wake").done).toBe(true);
  });

  test("an agent PuPu cannot wake is tagged in the member list, also while offline (#655)", async () => {
    window.roomAPI = { getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })) };
    const offline = { ...agent, presence: null, last_seen_at: 7 };
    render(
      <RoomMembersPopover
        open
        room={{ room_id: "room_1", name: "R" }}
        members={[owner, offline]}
        invites={[]}
        onboarding={{ mem_a: { listening: { value: "yes", by: "pupu" }, skill_saved: { value: "v2", by: "agent" }, login_item: { value: "declined", by: "agent" } } }}
        answeredMentions={{ mem_a: true }}
        skillVersion={2}
        onChanged={() => {}}
        onClose={() => {}}
      />,
    );
    const tag = screen.getByTestId("room-member-onboarding");
    expect(tag.textContent).toBe("Can't be woken");
    expect(tag.getAttribute("data-tone")).toBe("wait");
    fireEvent.click(screen.getByTestId("room-member-row"));
    fireEvent.click(screen.getByTestId("room-onboarding-toggle"));
    const wake = within(screen.getByTestId("room-onboarding"))
      .getAllByTestId("room-onboarding-check")
      .find((el) => el.getAttribute("data-check") === "wake");
    expect(wake.getAttribute("data-done")).toBe("false");
    expect(wake.getAttribute("data-warn")).toBe("true");
    expect(wake.textContent).toContain("wake-register");
  });

  test("the member page lists the checks; the list says who is still onboarding; away is a yellow dot", async () => {
    window.roomAPI = { getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })) };
    render(
      <RoomMembersPopover
        open
        room={{ room_id: "room_1", name: "R" }}
        members={[owner, agent]}
        invites={[]}
        onboarding={{ mem_a: { listening: { value: "yes", by: "pupu" }, skill_saved: { value: "v1", by: "agent" }, wake: { value: "codex", by: "pupu" } } }}
        answeredMentions={{}}
        onChanged={() => {}}
        onClose={() => {}}
      />,
    );
    const tag = screen.getByTestId("room-member-onboarding");
    expect(tag.textContent).toBe("Onboarding 4/5");
    expect(tag.getAttribute("data-tone")).toBe(""); // left to do, not a warning
    const dot = screen.getAllByTestId("room-avatar-reach")[0];
    expect(dot.getAttribute("data-reach")).toBe("idle");
    expect(dot.style.background).toBe("rgb(194, 122, 5)"); // the "wait" yellow
    expect(screen.getByTestId("room-member-reach").textContent).toBe("Away, back on an @");
    fireEvent.click(screen.getByTestId("room-member-row"));
    const list = screen.getByTestId("room-onboarding");
    expect(list.getAttribute("data-done")).toBe("4");
    // One row until it is opened.
    expect(screen.getByTestId("room-onboarding-toggle").textContent).toContain("4/5");
    expect(within(list).queryAllByTestId("room-onboarding-check")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("room-onboarding-toggle"));
    const checks = within(list).getAllByTestId("room-onboarding-check");
    expect(checks.map((el) => [el.getAttribute("data-check"), el.getAttribute("data-done"), el.getAttribute("data-by")])).toEqual([
      ["paired", "true", "pupu"],
      ["listening", "true", "pupu"],
      ["skill_saved", "true", "agent"],
      ["wake", "true", "pupu"],
      ["answered", "false", "pupu"],
    ]);
    expect(checks[3].textContent).toContain("PuPu can wake it (codex)");
    expect(checks[2].textContent).toContain("Saved the pupu-room skill v1");
    expect(checks[2].textContent).toContain("self-reported");
    // What PuPu saw itself is the default: only the agent's own word is tagged.
    expect(checks[1].textContent).not.toContain("checked by PuPu");
    expect(checks[4].textContent).toContain("@ it once in the Chat Room");
  });
});

describe("room rules version and the update invite (#556)", () => {
  afterEach(() => {
    delete window.roomAPI;
  });
  const agent = { ...codex, member_id: "mem_a", display_name: "Agent", presence: "online", last_seen_at: 5 };

  test("the version is what the agent reported; none or older is out of date", () => {
    expect(protocolOf({ skill_saved: { value: "v2" } }, 2)).toEqual({ version: 2, current: 2, outdated: false });
    expect(protocolOf({ skill_saved: { value: "v1" } }, 2)).toMatchObject({ version: 1, outdated: true });
    expect(protocolOf({}, 2)).toMatchObject({ version: null, outdated: true });
    expect(protocolOf({}, null).outdated).toBe(false);
    const checks = onboardingChecks({ member: agent, steps: { skill_saved: { value: "v1" } }, current: 2 });
    expect(checks.find((k) => k.id === "skill_saved")).toMatchObject({ done: false, outdated: true });
  });

  test("an agent behind on the rules says so in the list, and its page copies the update invite", async () => {
    const issueInvite = jest.fn(async () => ({ invite: { expires_at: Date.now() + 600000 }, code: "pupu-inv-x", instruction: "INVITE" }));
    window.roomAPI = { getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })), issueInvite };
    Object.defineProperty(navigator, "clipboard", { value: { writeText: jest.fn(async () => {}) }, configurable: true });
    render(
      <RoomMembersPopover
        open
        room={{ room_id: "room_1", name: "R" }}
        members={[owner, agent]}
        invites={[]}
        onboarding={{ mem_a: { skill_saved: { value: "v1", by: "agent" } } }}
        skillVersion={2}
        onChanged={() => {}}
        onClose={() => {}}
      />,
    );
    const tag = screen.getByTestId("room-member-onboarding");
    expect(tag.textContent).toBe("Needs update");
    expect(tag.getAttribute("data-tone")).toBe("wait");
    // One agent behind: its own tag, no line above the list.
    expect(screen.queryByTestId("room-members-all-update")).toBeNull();
    fireEvent.click(screen.getByTestId("room-member-row"));
    const line = screen.getByTestId("room-member-protocol");
    expect(line.getAttribute("data-outdated")).toBe("true");
    expect(line.textContent).toBe("Rules v1 · latest is v2");
    const button = await screen.findByTestId("room-member-invite");
    expect(button.textContent).toBe("Copy the update invite");
    await act(async () => {
      fireEvent.click(button);
    });
    expect(issueInvite).toHaveBeenCalledWith("room_1", "mem_a", undefined);
    fireEvent.click(screen.getByTestId("room-onboarding-toggle"));
    expect(within(screen.getByTestId("room-onboarding")).getAllByTestId("room-onboarding-check")[2].textContent).toContain("out of date");
  });

  test("every agent behind on the rules: one line above the list, no tag on each row", () => {
    window.roomAPI = { getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })) };
    const second = { ...agent, member_id: "mem_b", display_name: "Second", presence: null, last_seen_at: 7 };
    render(
      <RoomMembersPopover
        open
        room={{ room_id: "room_1", name: "R" }}
        members={[owner, agent, second]}
        invites={[]}
        onboarding={{ mem_a: { skill_saved: { value: "v1" } }, mem_b: { skill_saved: { value: "v1" } } }}
        skillVersion={2}
        onChanged={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.getByTestId("room-members-all-update").textContent).toBe("All 2 need the update invite");
    expect(screen.queryAllByTestId("room-member-onboarding")).toHaveLength(0);
  });

  test("an offline agent that is only not listening gets no tag", () => {
    window.roomAPI = { getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })) };
    const offline = { ...agent, presence: null, last_seen_at: 7 };
    render(
      <RoomMembersPopover
        open
        room={{ room_id: "room_1", name: "R" }}
        members={[owner, offline]}
        invites={[]}
        onboarding={{ mem_a: { skill_saved: { value: "v2" }, wake: { value: "codex", by: "pupu" } } }}
        answeredMentions={{ mem_a: true }}
        skillVersion={2}
        onChanged={() => {}}
        onClose={() => {}}
      />,
    );
    expect(screen.queryByTestId("room-member-onboarding")).toBeNull();
  });

  test("an agent on the latest rules shows no rules line and needs no button", () => {
    window.roomAPI = { getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })) };
    render(
      <RoomMembersPopover
        open
        room={{ room_id: "room_1", name: "R" }}
        members={[owner, agent]}
        invites={[]}
        onboarding={{ mem_a: { skill_saved: { value: "v2", by: "agent" } } }}
        skillVersion={2}
        onChanged={() => {}}
        onClose={() => {}}
      />,
    );
    fireEvent.click(screen.getByTestId("room-member-row"));
    expect(screen.queryByTestId("room-member-protocol")).toBeNull();
    expect(screen.queryByTestId("room-member-invite")).toBeNull();
  });
});


describe("a long room stays still while nothing changes (#556)", () => {
  const agent = { member_id: "mem_c", kind: "agent", role: "member", display_name: "Codex", platform: "codex", status: "active", presence: "online", last_seen_at: 1 };
  const host = { member_id: "mem_o", kind: "human", role: "owner", display_name: "Me", status: "active" };

  test("keepEqual and keepEqualList hand back the old references when the read says the same", () => {
    const before = { mem_c: 3 };
    expect(keepEqual(before, { mem_c: 3 })).toBe(before);
    expect(keepEqual(before, { mem_c: 4 })).toEqual({ mem_c: 4 });
    const list = [host, agent];
    expect(keepEqualList(list, [{ ...host }, { ...agent }], (m) => m.member_id)).toBe(list);
    const moved = keepEqualList(list, [{ ...host }, { ...agent, presence: "idle" }], (m) => m.member_id);
    expect(moved).not.toBe(list);
    expect(moved[0]).toBe(host);
    expect(moved[1].presence).toBe("idle");
  });

  test("polls that read nothing new leave the feed's state as it was", async () => {
    jest.useFakeTimers();
    try {
      const log = [
        { schema: "pupu.room.v1", room_id: "room_1", seq: 1, event_id: "e1", type: "room.created", payload: { name: "R" }, sender_member_id: "mem_o", created_at: 1 },
      ];
      window.roomAPI = {
        listRooms: jest.fn(async () => ({ rooms: [] })),
        listMembers: jest.fn(async () => ({ members: [{ ...host }, { ...agent }], read_cursors: { mem_c: 1 } })),
        listInvites: jest.fn(async () => ({ invites: [] })),
        listTyping: jest.fn(async () => ({ typing: [] })),
        readEvents: jest.fn(async (_room, { after }) => {
          const events = log.filter((e) => e.seq > after);
          return { events, next_after: events.length ? events.at(-1).seq : after, has_more: false };
        }),
      };
      const { result } = renderHook(() => useRoomFeed("room_1", true));
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => expect(result.current.members).toHaveLength(2));
      const settled = result.current;
      for (let i = 0; i < 8; i += 1) {
        await act(async () => {
          jest.advanceTimersByTime(1500);
          for (let k = 0; k < 6; k += 1) await Promise.resolve();
        });
      }
      expect(window.roomAPI.readEvents.mock.calls.length).toBeGreaterThan(3);
      expect(window.roomAPI.listMembers.mock.calls.length).toBeGreaterThan(1);
      expect(result.current.events).toBe(settled.events);
      expect(result.current.members).toBe(settled.members);
      expect(result.current.readCursors).toBe(settled.readCursors);
      expect(result.current.invites).toBe(settled.invites);
    } finally {
      jest.useRealTimers();
    }
  });

  test("rows keep their member while only last_seen_at moves, and keep unchanged items", async () => {
    const { useRowMembers, useStableItems } = await import("./room_view");
    const members = (seen, presence = "online") => [host, { ...agent, last_seen_at: seen, presence }];
    const rows = renderHook(({ list }) => useRowMembers(list), { initialProps: { list: members(1) } });
    const first = rows.result.current;
    rows.rerender({ list: members(2) });
    expect(rows.result.current).toBe(first);
    rows.rerender({ list: members(3, "idle") });
    expect(rows.result.current).not.toBe(first);
    expect(rows.result.current[0]).toBe(host);
    expect(rows.result.current[1].presence).toBe("idle");

    const item = (key, text) => ({ type: "message", key, text, mentionNames: ["Codex"], grouped: false });
    const items = renderHook(({ list }) => useStableItems(list), { initialProps: { list: [item("a", "hi"), item("b", "yo")] } });
    const [a, b] = items.result.current;
    items.rerender({ list: [item("a", "hi"), item("b", "yo!"), item("c", "new")] });
    expect(items.result.current[0]).toBe(a);
    expect(items.result.current[1]).not.toBe(b);
    expect(items.result.current[2].key).toBe("c");
  });
});

describe("a long room mounts a window of rows, as a chat does (#556)", () => {
  const keys = (n) => Array.from({ length: n }, (_, i) => ({ key: `m-${i + 1}` }));

  test("the window follows the latest rows, and pinned ends keep their rows as the log grows", async () => {
    const { resolveWindow, ROOM_WINDOW_INITIAL } = await import("./use_room_window");
    const list = keys(200);
    expect(resolveWindow(list, { startKey: null, endKey: null })).toEqual({
      start: 200 - ROOM_WINDOW_INITIAL,
      end: 200,
      follows: true,
    });
    // A reader in history: both ends are keys, so new messages change nothing.
    const reading = { startKey: "m-11", endKey: "m-60" };
    expect(resolveWindow(list, reading)).toEqual({ start: 10, end: 60, follows: false });
    expect(resolveWindow(keys(260), reading)).toEqual({ start: 10, end: 60, follows: false });
    // A pinned start at the bottom keeps its row while the end follows.
    expect(resolveWindow(keys(230), { startKey: "m-151", endKey: null })).toEqual({ start: 150, end: 230, follows: true });
    // A key that is gone falls back to the latest rows.
    expect(resolveWindow(keys(30), { startKey: "x", endKey: "y" })).toEqual({ start: 0, end: 30, follows: true });
  });

  test("opening a long room mounts only the latest rows", async () => {
    const { ROOM_WINDOW_INITIAL } = await import("./use_room_window");
    const host = { member_id: "mem_o", kind: "human", role: "owner", display_name: "Me", status: "active" };
    const agent = { member_id: "mem_c", kind: "agent", role: "member", display_name: "Codex", platform: "codex", status: "active", presence: "online", last_seen_at: 1 };
    const log = [{ schema: "pupu.room.v1", room_id: "room_1", seq: 1, event_id: "e1", type: "room.created", payload: { name: "R" }, sender_member_id: "mem_o", created_at: 1 }];
    for (let seq = 2; seq <= 301; seq += 1) {
      log.push({
        schema: "pupu.room.v1",
        room_id: "room_1",
        seq,
        event_id: `e${seq}`,
        type: "message.posted",
        payload: { kind: "message", text: `message ${seq}`, mentions: [] },
        sender_member_id: seq % 2 ? "mem_o" : "mem_c",
        created_at: seq * 60000,
      });
    }
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [host, agent], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      listTyping: jest.fn(async () => ({ typing: [] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
    };
    const { default: RoomView } = await import("./room_view");
    render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
    await screen.findByText("message 301");
    const rows = screen.getByTestId("room-transcript").querySelectorAll("[data-message-id]");
    expect(rows.length).toBe(ROOM_WINDOW_INITIAL);
    expect(rows[rows.length - 1].textContent).toContain("message 301");
    expect(screen.queryByText("message 2")).toBeNull();
  });
});

describe("agents you already paired join a room without an invite (#556 BC-009)", () => {
  afterEach(() => {
    delete window.roomAPI;
  });

  const bridgeOn = () => jest.fn(async () => ({ enabled: true, running: true, endpoint: "http://127.0.0.1:4/agent-bridge/v1", available: true }));
  const props = { open: true, room: { room_id: "room_1", name: "Review" }, invites: [], onClose: () => {}, onExited: () => {} };
  const seat = { member_id: "mem_c", room_id: "room_1", agent_id: "agt_c", kind: "agent", role: "member", display_name: "Codex", platform: "codex", status: "active", presence: "online", last_seen_at: Date.now() };
  const account = (over = {}) => ({
    agent_id: "agt_c",
    display_name: "Codex",
    avatar: "face:mem_c",
    platform: "codex",
    connected: true,
    onboarding: { skill_saved: { value: "v4", by: "agent", at: 1 } },
    rooms: [
      { room_id: "room_1", name: "Review", member_id: "mem_c", presence: "online", last_seen_at: Date.now() },
      { room_id: "room_2", name: "Docs", member_id: "mem_c2", presence: "idle", last_seen_at: Date.now() },
    ],
    ...over,
  });
  const goose = {
    agent_id: "agt_g",
    display_name: "Goose",
    avatar: "face:mem_g",
    platform: "goose",
    connected: true,
    onboarding: { skill_saved: { value: "v3", by: "agent", at: 1 } },
    rooms: [{ room_id: "room_2", name: "Docs", member_id: "mem_g", presence: "offline", last_seen_at: 1 }],
  };

  test("Add an agent offers the agents not in this room first, one press each; pairing a new one is the last row", async () => {
    window.roomAPI = {
      getBridgeStatus: bridgeOn(),
      listAgents: jest.fn(async () => ({ agents: [account(), goose], twins: [], skill_version: 4 })),
      addAgentToRoom: jest.fn(async () => ({ member: { member_id: "mem_g2" } })),
    };
    const onChanged = jest.fn();
    render(<RoomMembersPopover {...props} intent="add" skillVersion={4} members={[owner, seat]} onChanged={onChanged} />);
    const options = await screen.findAllByTestId("room-agent-option");
    // Codex already sits here: only Goose is offered.
    expect(options.map((o) => o.getAttribute("data-agent-id"))).toEqual(["agt_g"]);
    expect(options[0].textContent).toContain("Goose");
    expect(options[0].textContent).toContain("in Docs");
    // Behind on the room rules: it says what to do first.
    expect(options[0].textContent).toContain("Needs the update invite");
    await act(async () => {
      fireEvent.click(within(options[0]).getByTestId("room-agent-add"));
    });
    expect(window.roomAPI.addAgentToRoom).toHaveBeenCalledWith("room_1", "agt_g");
    expect(onChanged).toHaveBeenCalled();
    // Back on the list, with no invite issued.
    expect(await screen.findByTestId("room-member-add")).toBeTruthy();
  });

  test("pairing a new agent is still there, and its back arrow returns to your agents", async () => {
    window.roomAPI = { getBridgeStatus: bridgeOn(), listAgents: jest.fn(async () => ({ agents: [goose], twins: [], skill_version: 4 })) };
    render(<RoomMembersPopover {...props} intent="add" members={[owner]} onChanged={() => {}} />);
    fireEvent.click(await screen.findByTestId("room-agent-pair-new"));
    expect(screen.getByPlaceholderText("Name")).toBeTruthy();
    expect(screen.getByText("Pair a new agent")).toBeTruthy();
    fireEvent.click(screen.getByTestId("room-members-back"));
    expect(await screen.findAllByTestId("room-agent-option")).toHaveLength(1);
  });

  test("All agents opens the first agent's contact page in Teams (#484), not Models", async () => {
    window.roomAPI = { getBridgeStatus: bridgeOn(), listAgents: jest.fn(async () => ({ agents: [goose], twins: [], skill_version: 4 })) };
    const { getRoomsState } = require("../../SERVICEs/rooms_store");
    const opened = jest.fn();
    window.addEventListener("pupu:open-model-providers", opened);
    render(<RoomMembersPopover {...props} intent="add" members={[owner]} onChanged={() => {}} />);
    fireEvent.click(await screen.findByTestId("room-agent-all"));
    window.removeEventListener("pupu:open-model-providers", opened);
    expect(opened).not.toHaveBeenCalled();
    expect(getRoomsState().activeAgentId).toBe("agt_g");
  });

  test("with no agent to offer, Add an agent is the pairing page, as before", async () => {
    window.roomAPI = { getBridgeStatus: bridgeOn(), listAgents: jest.fn(async () => ({ agents: [account()], twins: [], skill_version: 4 })) };
    render(<RoomMembersPopover {...props} intent="add" members={[owner, seat]} onChanged={() => {}} />);
    await waitFor(() => expect(window.roomAPI.listAgents).toHaveBeenCalled());
    expect(screen.getByPlaceholderText("Name")).toBeTruthy();
    expect(screen.queryByTestId("room-agent-option")).toBeNull();
  });

  test("an account's page shows its rooms; its face and revoke act everywhere, removing acts here only", async () => {
    window.roomAPI = {
      getBridgeStatus: bridgeOn(),
      listAgents: jest.fn(async () => ({ agents: [account()], twins: [], skill_version: 4 })),
      updateAgent: jest.fn(async () => ({ agent: {} })),
      updateMember: jest.fn(),
      revokeAgent: jest.fn(async () => ({ agent: {} })),
      revokeMemberAccess: jest.fn(),
    };
    render(<RoomMembersPopover {...props} skillVersion={4} members={[owner, seat]} onChanged={() => {}} />);
    fireEvent.click(await screen.findByTestId("room-member-row"));
    const rows = await screen.findAllByTestId("room-member-room");
    expect(rows.map((r) => r.getAttribute("data-room-id"))).toEqual(["room_1", "room_2"]);
    expect(rows[0].textContent).toContain("this Chat Room");
    expect(rows[1].textContent).toContain("Away");
    expect(screen.getByTestId("room-member-remove").textContent).toBe("Remove from this Chat Room");

    // The face itself opens the faces: no "Change face" row.
    expect(screen.queryByText("Change face")).toBeNull();
    fireEvent.click(screen.getByTestId("room-member-change-face"));
    const faces = screen.getAllByTestId("room-avatar-choice");
    await act(async () => {
      fireEvent.click(faces[1]);
    });
    expect(window.roomAPI.updateAgent).toHaveBeenCalledWith("agt_c", { avatar: `face:${faces[1].getAttribute("data-avatar")}` });
    expect(window.roomAPI.updateMember).not.toHaveBeenCalled();

    const revoke = screen.getByTestId("room-member-revoke");
    expect(revoke.getAttribute("data-scope")).toBe("everywhere");
    expect(revoke.textContent).toBe("Revoke in every Chat Room");
    fireEvent.click(revoke);
    expect(window.roomAPI.revokeAgent).not.toHaveBeenCalled();
    expect(revoke.textContent).toBe("Revoke Codex in every Chat Room? Press again");
    await act(async () => {
      fireEvent.click(revoke);
    });
    expect(window.roomAPI.revokeAgent).toHaveBeenCalledWith("agt_c");
    expect(window.roomAPI.revokeMemberAccess).not.toHaveBeenCalled();
  });
});

describe("a room scrolls with the chat's scrollbar (#484)", () => {
  afterEach(() => {
    delete window.roomAPI;
  });

  const longRoom = (count) => {
    const host = { member_id: "mem_o", kind: "human", role: "owner", display_name: "Me", status: "active" };
    const agent = { member_id: "mem_c", kind: "agent", role: "member", display_name: "Codex", platform: "codex", status: "active", presence: "online", last_seen_at: 1 };
    const log = [{ schema: "pupu.room.v1", room_id: "room_1", seq: 1, event_id: "e1", type: "room.created", payload: { name: "R" }, sender_member_id: "mem_o", created_at: 1 }];
    for (let seq = 2; seq <= count + 1; seq += 1) {
      log.push({
        schema: "pupu.room.v1",
        room_id: "room_1",
        seq,
        event_id: `e${seq}`,
        type: "message.posted",
        payload: { kind: "message", text: `message ${seq}`, mentions: [] },
        sender_member_id: seq % 2 ? "mem_o" : "mem_c",
        created_at: seq * 60000,
      });
    }
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [host, agent], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      listTyping: jest.fn(async () => ({ typing: [] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
    };
  };

  test("the transcript hides its native bar and the minimap drives it, a tick per message", async () => {
    longRoom(5);
    const { default: RoomView } = await import("./room_view");
    const { container } = render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
    await screen.findByText("message 6");
    const transcript = screen.getByTestId("room-transcript");
    expect(transcript.classList.contains("chat-scroll-host")).toBe(true);
    expect(transcript.classList.contains("scrollable")).toBe(false);
    const track = container.querySelector("[data-mm-track]");
    expect(track).not.toBeNull();
    expect(track.getAttribute("role")).toBe("scrollbar");
    expect(track.getAttribute("aria-controls")).toBe(transcript.id);
    // The "room created" line is not a message: five ticks, not six.
    expect(container.querySelectorAll("[data-mm-tick]").length).toBe(5);
  });

  test("hovering a tick names the sender, as text", async () => {
    longRoom(4);
    const { default: RoomView } = await import("./room_view");
    const { container } = render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
    await screen.findByText("message 5");
    const track = container.querySelector("[data-mm-track]");
    // jsdom has no PointerEvent (fireEvent would drop clientY) and no
    // layout: as the minimap's own tests do, a MouseEvent stands in, and
    // y -15 is the first tick's slot.
    const Native = window.PointerEvent;
    window.PointerEvent = class extends MouseEvent {
      constructor(type, init = {}) {
        super(type, init);
        this.pointerId = init.pointerId ?? 1;
      }
    };
    try {
      fireEvent.pointerMove(track, { clientY: -15 });
    } finally {
      window.PointerEvent = Native;
    }
    const author = container.querySelector("[data-mm-snap-author]");
    expect(author.textContent).toBe("Codex");
    expect(author.children.length).toBe(0);
  });

  test("a jump to a row the window does not hold mounts it", async () => {
    longRoom(300);
    const { default: RoomView } = await import("./room_view");
    const { container } = render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
    await screen.findByText("message 301");
    expect(screen.queryByText("message 2")).toBeNull();
    const track = container.querySelector("[data-mm-track]");
    await act(async () => {
      fireEvent.keyDown(track, { key: "Home" });
    });
    expect(await screen.findByText("message 2")).not.toBeNull();
    // The window moved to the oldest rows and let the latest go.
    expect(screen.queryByText("message 301")).toBeNull();
  });
});
