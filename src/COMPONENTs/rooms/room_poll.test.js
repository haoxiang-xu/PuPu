import { act, fireEvent, render, screen } from "@testing-library/react";
import { PollCard, nextChoices, pollOf, tallyPoll } from "./room_poll";
import { pollsFromEvents } from "./use_room_feed";

/* A poll in a chat room (#647): the card draws the votes the log holds,
   and the owner votes by pressing an option. */

const OWNER = "mem_owner";
const CLAUDE = "mem_claude";
const CODEX = "mem_codex";

const membersById = {
  [OWNER]: { member_id: OWNER, display_name: "Haoxiang", kind: "human", role: "owner", status: "active" },
  [CLAUDE]: { member_id: CLAUDE, display_name: "Claude", kind: "agent", status: "active" },
  [CODEX]: { member_id: CODEX, display_name: "Codex", kind: "agent", status: "active" },
};

const item = (over = {}) => ({
  type: "message",
  key: "m-9",
  seq: 9,
  kind: "poll",
  text: "Which store first?",
  mentions: [OWNER, CODEX],
  mentionNames: [],
  quietNames: [],
  senderName: "Claude",
  sender: membersById[CLAUDE],
  blocks: [{ type: "poll", options: ["SQLite", "Postgres"], multiple: false }],
  ...over,
});

describe("poll data", () => {
  test("pollOf reads a poll message's block only", () => {
    expect(pollOf(item())).toEqual({ options: ["SQLite", "Postgres"], multiple: false });
    expect(pollOf(item({ kind: "message" }))).toBeNull();
    expect(pollOf(item({ blocks: [{ type: "poll", options: ["only one"] }] }))).toBeNull();
    expect(pollOf(item({ blocks: null }))).toBeNull();
  });

  test("nextChoices: one pick replaces, the same pick takes it back; several toggle", () => {
    expect(nextChoices([], 1, false)).toEqual([1]);
    expect(nextChoices([0], 1, false)).toEqual([1]);
    expect(nextChoices([1], 1, false)).toEqual([]);
    expect(nextChoices([2], 0, true)).toEqual([0, 2]);
    expect(nextChoices([0, 2], 2, true)).toEqual([0]);
  });

  test("pollsFromEvents replays votes and the first closing in log order", () => {
    const polls = pollsFromEvents([
      { type: "vote.changed", sender_member_id: CODEX, payload: { target_seq: 9, choices: [1] } },
      { type: "vote.changed", sender_member_id: OWNER, payload: { target_seq: 9, choices: [0] } },
      { type: "vote.changed", sender_member_id: CODEX, payload: { target_seq: 9, choices: [0] } },
      { type: "vote.changed", sender_member_id: CLAUDE, payload: { target_seq: 9, choices: [1] } },
      { type: "vote.changed", sender_member_id: CLAUDE, payload: { target_seq: 9, choices: [] } },
      { type: "poll.closed", sender_member_id: CLAUDE, created_at: 5, payload: { target_seq: 9 } },
      { type: "poll.closed", sender_member_id: OWNER, created_at: 6, payload: { target_seq: 9 } },
      { type: "reaction.changed", sender_member_id: OWNER, payload: { target_seq: 9, emoji: "👀", on: true } },
    ]);
    expect(polls).toEqual({
      9: {
        votes: [
          { memberId: OWNER, choices: [0] },
          { memberId: CODEX, choices: [0] },
        ],
        closedBy: CLAUDE,
        closedAt: 5,
      },
    });
  });

  test("tallyPoll counts, finds the owner's picks and whom it waits on", () => {
    const tally = tallyPoll({
      poll: pollOf(item()),
      state: { votes: [{ memberId: CODEX, choices: [1] }] },
      ownerId: OWNER,
      mentions: [OWNER, CODEX],
      membersById,
    });
    expect(tally).toMatchObject({ counts: [0, 1], total: 1, top: 1, mine: [], waitingOn: [OWNER] });
  });
});

describe("PollCard (#647)", () => {
  test("pressing an option votes for it; pressing it again takes the vote back", async () => {
    const onVote = jest.fn(async () => {});
    const { rerender } = render(
      <PollCard item={item()} state={undefined} ownerId={OWNER} membersById={membersById} onVote={onVote} onClose={jest.fn()} />,
    );
    expect(screen.getByTestId("room-poll-card").dataset.state).toBe("open");
    await act(async () => {
      fireEvent.click(screen.getAllByTestId("room-poll-option")[1]);
    });
    expect(onVote).toHaveBeenLastCalledWith(9, [1]);
    rerender(
      <PollCard
        item={item()}
        state={{ votes: [{ memberId: OWNER, choices: [1] }], closedBy: null }}
        ownerId={OWNER}
        membersById={membersById}
        onVote={onVote}
        onClose={jest.fn()}
      />,
    );
    expect(screen.getAllByTestId("room-poll-option")[1].dataset.picked).toBe("true");
    await act(async () => {
      fireEvent.click(screen.getAllByTestId("room-poll-option")[1]);
    });
    expect(onVote).toHaveBeenLastCalledWith(9, []);
  });

  test("a closed poll takes no presses and shows no Close", async () => {
    const onVote = jest.fn();
    render(
      <PollCard
        item={item()}
        state={{ votes: [{ memberId: CODEX, choices: [0] }], closedBy: CLAUDE }}
        ownerId={OWNER}
        membersById={membersById}
        onVote={onVote}
        onClose={jest.fn()}
      />,
    );
    expect(screen.getByTestId("room-poll-card").dataset.state).toBe("closed");
    expect(screen.queryByTestId("room-poll-close")).toBeNull();
    const option = screen.getAllByTestId("room-poll-option")[1];
    expect(option.disabled).toBe(true);
    fireEvent.click(option);
    expect(onVote).not.toHaveBeenCalled();
  });

  test("Close closes this poll; a failed vote says so", async () => {
    const onClose = jest.fn(async () => {});
    const onVote = jest.fn(async () => {
      throw Object.assign(new Error("closed"), { code: "poll_closed" });
    });
    render(<PollCard item={item()} state={undefined} ownerId={OWNER} membersById={membersById} onVote={onVote} onClose={onClose} />);
    await act(async () => {
      fireEvent.click(screen.getByTestId("room-poll-close"));
    });
    expect(onClose).toHaveBeenCalledWith(9);
    await act(async () => {
      fireEvent.click(screen.getAllByTestId("room-poll-option")[0]);
    });
    expect(screen.getByTestId("room-poll-failed")).toBeTruthy();
  });
});
