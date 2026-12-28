import { fireEvent, render, screen } from "@testing-library/react";
import { buildThread, buildTranscript } from "./room_transcript";
import { TaskLanes, laneSummary } from "./room_task";

/* A team task (#645): the lead's task card in the room, with one lane per
   helper from that helper's latest status message in the task's thread. */

const t = (key, vars = {}) =>
  Object.keys(vars).length ? `${key}(${Object.values(vars).join(",")})` : key;

const owner = { member_id: "mem_o", kind: "human", role: "owner", display_name: "Hao", status: "active" };
const lead = { member_id: "mem_l", kind: "agent", role: "member", display_name: "Claude", platform: "claude", status: "active" };
const codex = { member_id: "mem_c", kind: "agent", role: "member", display_name: "Codex", platform: "codex", status: "active" };
const gemini = { member_id: "mem_g", kind: "agent", role: "member", display_name: "Gemini", platform: "gemini", status: "active" };
const members = [owner, lead, codex, gemini];

const ev = (seq, type, payload, sender) => ({
  schema: "pupu.room.v1",
  room_id: "room_1",
  seq,
  event_id: `evt_${seq}`,
  type,
  sender_member_id: sender,
  client_message_id: null,
  payload,
  created_at: 1000 * seq,
});
const post = (seq, sender, payload) =>
  ev(seq, "message.posted", { kind: "message", text: "", reply_to: null, mentions: [], ...payload }, sender);
const bar = (done, total, label = "") => ({ type: "progress", label, done, total });

const TASK = post(2, "mem_l", { kind: "task", text: "Export feature", reply_to: 1, blocks: [bar(0, 3, "Overall")] });

describe("task lanes in the transcript (#645)", () => {
  test("each helper's latest status in the thread is its lane, edits applied; the lead and plain replies are not", () => {
    const items = buildTranscript({
      t,
      members,
      events: [
        post(1, "mem_o", { text: "@all build export" }),
        TASK,
        post(3, "mem_l", { text: "@Codex UI is yours", thread_root: 2 }),
        post(4, "mem_c", { kind: "status", text: "UI", thread_root: 2, blocks: [bar(1, 4, "UI")] }),
        post(5, "mem_l", { kind: "status", text: "API", thread_root: 2, blocks: [bar(1, 2)] }),
        post(6, "mem_g", { kind: "status", text: "Docs\nmore", thread_root: 2, blocks: [{ type: "checklist", items: [{ text: "Outline", state: "done" }, { text: "Write", state: "doing" }, { text: "Old", state: "skipped" }] }] }),
        ev(7, "message.edited", { target_seq: 4, text: "UI", blocks: [bar(3, 4, "UI")] }, "mem_c"),
        post(8, "mem_c", { text: "question for Claude", thread_root: 2 }),
        // Only the sender's edit counts; another member's is ignored.
        ev(9, "message.edited", { target_seq: 6, text: "x", blocks: null }, "mem_c"),
        ev(10, "message.edited", { target_seq: 2, text: "Export feature", blocks: [bar(1, 3, "Overall")] }, "mem_l"),
      ],
    });
    expect(items.map((i) => i.seq)).toEqual([1, 2]);
    const task = items[1];
    expect(task).toMatchObject({ kind: "task", blocks: [bar(1, 3, "Overall")], edited: true });
    expect(task.thread.count).toBe(5);
    expect(task.lanes).toEqual([
      { memberId: "mem_c", seq: 4, blocks: [bar(3, 4, "UI")], text: "UI", at: 7000 },
      { memberId: "mem_g", seq: 6, blocks: [{ type: "checklist", items: [{ text: "Outline", state: "done" }, { text: "Write", state: "doing" }, { text: "Old", state: "skipped" }] }], text: "Docs\nmore", at: 6000 },
    ]);
  });

  test("a newer status replaces a helper's lane, and an edit of the older one no longer moves it", () => {
    const items = buildTranscript({
      t,
      members,
      events: [
        TASK,
        post(3, "mem_c", { kind: "status", text: "UI", thread_root: 2, blocks: [bar(1, 4)] }),
        post(4, "mem_c", { kind: "status", text: "Tests", thread_root: 2, blocks: [bar(0, 8)] }),
        ev(5, "message.edited", { target_seq: 3, text: "UI", blocks: [bar(4, 4)] }, "mem_c"),
      ],
    });
    expect(items[0].lanes).toEqual([{ memberId: "mem_c", seq: 4, blocks: [bar(0, 8)], text: "Tests", at: 4000 }]);
  });

  test("status replies under a status (not a task) make no lanes, and the thread panel's root has none", () => {
    const events = [
      post(2, "mem_l", { kind: "status", text: "Plan", blocks: [bar(0, 3)] }),
      post(3, "mem_c", { kind: "status", text: "UI", thread_root: 2, blocks: [bar(1, 4)] }),
    ];
    expect(buildTranscript({ t, members, events })[0].lanes).toBeNull();
    const panel = buildThread({ rootSeq: 2, t, members, events: [TASK, post(3, "mem_c", { kind: "status", text: "UI", thread_root: 2, blocks: [bar(1, 4)] })] });
    expect(panel.map((i) => i.seq)).toEqual([2, 3]);
    expect(panel[0].lanes).toBeNull();
  });
});

describe("laneSummary", () => {
  test("a bar, else a checklist's done of counted items and the item being done, else the first line", () => {
    expect(laneSummary({ blocks: [bar(2, 5, "Tests")], text: "x" })).toEqual({ done: 2, total: 5, note: "Tests" });
    expect(
      laneSummary({
        blocks: [{ type: "checklist", title: "Plan", items: [{ text: "A", state: "done" }, { text: "B", state: "doing" }, { text: "C", state: "skipped" }] }],
        text: "x",
      }),
    ).toEqual({ done: 1, total: 2, note: "B" });
    expect(laneSummary({ blocks: null, text: "Reading the code\nmore" })).toEqual({ done: null, total: null, note: "Reading the code" });
    // A malformed block is left out, as the message blocks do.
    expect(laneSummary({ blocks: [{ type: "progress", done: 1 }], text: "Hi" })).toEqual({ done: null, total: null, note: "Hi" });
  });
});

describe("TaskLanes", () => {
  const membersById = Object.fromEntries(members.map((m) => [m.member_id, m]));

  test("one row per helper with its bar and count; a row opens the thread", () => {
    const onOpen = jest.fn();
    render(
      <TaskLanes
        membersById={membersById}
        onOpen={onOpen}
        lanes={[
          { memberId: "mem_c", seq: 4, blocks: [bar(4, 4, "UI")], text: "UI", at: 1 },
          { memberId: "mem_g", seq: 6, blocks: null, text: "Reading", at: 2 },
        ]}
      />,
    );
    const rows = screen.getAllByTestId("room-task-lane");
    expect(rows.map((r) => r.getAttribute("data-member-id"))).toEqual(["mem_c", "mem_g"]);
    expect(rows[0].textContent).toContain("Codex");
    expect(rows[0].textContent).toContain("4 / 4");
    expect(screen.getByTestId("room-task-lane-fill").style.width).toBe("100%");
    // No count, no bar.
    expect(rows[1].textContent).toContain("Reading");
    expect(rows[1].querySelector('[role="progressbar"]')).toBeNull();
    fireEvent.click(rows[1]);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  test("nothing without lanes; past six, the rest is a count", () => {
    const { container, rerender } = render(<TaskLanes lanes={[]} membersById={membersById} />);
    expect(container.firstChild).toBeNull();
    const lanes = Array.from({ length: 8 }, (_, i) => ({ memberId: `mem_${i}`, seq: i + 3, blocks: [bar(i, 8)], text: "", at: i }));
    rerender(<TaskLanes lanes={lanes} membersById={membersById} />);
    expect(screen.getAllByTestId("room-task-lane")).toHaveLength(6);
    expect(screen.getByTestId("room-task-lanes").textContent).toContain("2 more in the thread");
  });
});
