import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { buildTranscript } from "./room_transcript";
import { MAX_FILE_BYTES, formatBytes } from "./room_files";

/* Files in a room message (#588, BC-014): the composer uploads on pick,
   a send names the uploaded files, every message shows its files and a
   click opens one through the local file opener. */

jest.mock("../../SERVICEs/toast", () => ({ toast: { error: jest.fn() } }));

const t = (key, vars = {}) =>
  Object.keys(vars).length ? `${key}(${Object.values(vars).join(",")})` : key;

const owner = { member_id: "mem_o", kind: "human", role: "owner", display_name: "Hao", status: "active" };
const codex = { member_id: "mem_c", kind: "agent", role: "member", display_name: "Codex", platform: "codex", status: "active", presence: "online" };

const ev = (seq, type, payload, sender = "mem_o") => ({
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

const spec = {
  file_id: "file_000000000000000000000001",
  name: "spec.md",
  size: 2048,
  mime: "text/markdown",
  path: "/Users/hao/Library/Application Support/PuPu/room-files/room_1/file_1/spec.md",
};

// jsdom has no Blob.arrayBuffer; Electron's renderer does.
beforeAll(() => {
  if (typeof Blob.prototype.arrayBuffer !== "function") {
    // eslint-disable-next-line no-extend-native
    Blob.prototype.arrayBuffer = function arrayBuffer() {
      return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.readAsArrayBuffer(this);
      });
    };
  }
  if (typeof global.TextEncoder === "undefined") global.TextEncoder = require("util").TextEncoder;
});

describe("room files in the transcript (#588)", () => {
  test("a message keeps its files; a pending send shows them at once", () => {
    const items = buildTranscript({
      t,
      members: [owner, codex],
      events: [
        ev(1, "room.created", { name: "R" }),
        ev(2, "message.posted", { kind: "message", text: "", mentions: [], reply_to: null, attachments: [spec] }),
        ev(3, "message.posted", { kind: "message", text: "plain", mentions: [], reply_to: null }, "mem_c"),
      ],
      pending: [{ clientMessageId: "cm_1", text: "", mentions: [], createdAt: 9000, attachments: [spec] }],
    });
    const messages = items.filter((i) => i.type === "message");
    expect(messages[0].attachments).toEqual([spec]);
    expect(messages[1].attachments).toBeNull();
    expect(messages[2]).toMatchObject({ pending: true, attachments: [spec] });
  });

  test("sizes read the way a person says them", () => {
    expect(formatBytes(900)).toBe("900 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(300 * 1024)).toBe("300 KB");
    expect(formatBytes(MAX_FILE_BYTES)).toBe("25 MB");
  });
});

describe("room composer files (#588)", () => {
  let log;
  const mount = async (extra = []) => {
    log = [ev(1, "room.created", { name: "R" }), ...extra];
    let nextId = 1;
    window.unchainAPI = { openLocalFile: jest.fn(async () => ({ ok: true, action: "opened", error: "" })) };
    window.roomAPI = {
      listRooms: jest.fn(async () => ({ rooms: [] })),
      listMembers: jest.fn(async () => ({ members: [owner, codex], read_cursors: {} })),
      listInvites: jest.fn(async () => ({ invites: [] })),
      getBridgeStatus: jest.fn(async () => ({ enabled: true, running: true, available: true })),
      readEvents: jest.fn(async (_room, { after }) => {
        const events = log.filter((e) => e.seq > after);
        return { events, next_after: events.length ? events[events.length - 1].seq : after, has_more: false };
      }),
      uploadFile: jest.fn(async (_room, { name, mime }) => {
        const file_id = `file_${String(nextId++).padStart(24, "0")}`;
        return { file: { file_id, name, size: 3, mime: mime || "application/octet-stream", path: `/files/${file_id}/${name}` } };
      }),
      discardFile: jest.fn(async (_room, file_id) => ({ file_id, discarded: true })),
      postMessage: jest.fn(async () => ({})),
    };
    const { default: RoomView } = await import("./room_view");
    const view = render(<RoomView room={{ room_id: "room_1", name: "R" }} active />);
    await waitFor(() => expect(window.roomAPI.listMembers).toHaveBeenCalled());
    const composer = view.container.querySelector('[data-testid="room-composer"]');
    const input = within(composer).getByTestId("room-file-input");
    const pick = async (...files) => {
      await act(async () => {
        fireEvent.change(input, { target: { files } });
      });
    };
    return { view, composer, input, pick };
  };

  afterEach(() => {
    delete window.roomAPI;
    delete window.unchainAPI;
  });

  test("the paperclip opens the file picker", async () => {
    const { composer, input } = await mount();
    const click = jest.spyOn(input, "click").mockImplementation(() => {});
    fireEvent.click(within(composer).getByTestId("attach-file-toggle"));
    expect(click).toHaveBeenCalled();
    expect(within(composer).getByTestId("attach-file-toggle").getAttribute("aria-label")).toBe("Attach files");
  });

  test("a picked file uploads at once; a send of files alone names them", async () => {
    const { composer, pick } = await mount();
    await pick(new File(["abc"], "notes.txt", { type: "text/plain" }));
    await waitFor(() => expect(window.roomAPI.uploadFile).toHaveBeenCalledTimes(1));
    const [room, sent] = window.roomAPI.uploadFile.mock.calls[0];
    expect(room).toBe("room_1");
    expect(Object.keys(sent).sort()).toEqual(["bytes", "mime", "name"]);
    expect(sent).toMatchObject({ name: "notes.txt", mime: "text/plain" });
    expect(Array.from(sent.bytes)).toEqual([97, 98, 99]);
    await waitFor(() =>
      expect(within(composer).getByTestId("room-composer-file").getAttribute("data-state")).toBe("ready"),
    );

    const textarea = composer.querySelector("textarea");
    await act(async () => {
      fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    });
    expect(window.roomAPI.postMessage).toHaveBeenCalledTimes(1);
    const message = window.roomAPI.postMessage.mock.calls[0][1];
    expect(message.text).toBe("");
    expect(message.attachments).toEqual(["file_000000000000000000000001"]);
    // The chip left with the send; the pending row already shows the file.
    expect(within(composer).queryByTestId("room-composer-file")).toBeNull();
    const mine = screen.getByTestId("room-message-owner");
    expect(within(mine).getByTestId("room-file").textContent).toContain("notes.txt");
  });

  test("taking a file out discards its upload; too large or too many never upload", async () => {
    const { composer, pick } = await mount();
    await pick(new File(["abc"], "a.txt"));
    await waitFor(() =>
      expect(within(composer).getByTestId("room-composer-file").getAttribute("data-state")).toBe("ready"),
    );
    fireEvent.click(within(composer).getByTestId("room-composer-file-remove"));
    expect(within(composer).queryByTestId("room-composer-file")).toBeNull();
    expect(window.roomAPI.discardFile).toHaveBeenCalledWith("room_1", "file_000000000000000000000001");

    const huge = new File(["x"], "huge.bin");
    Object.defineProperty(huge, "size", { value: MAX_FILE_BYTES + 1 });
    await pick(huge);
    expect(window.roomAPI.uploadFile).toHaveBeenCalledTimes(1);
    expect(composer.textContent).toContain("huge.bin is larger than 25 MB.");

    const eleven = Array.from({ length: 11 }, (_, i) => new File(["x"], `f${i}.txt`));
    await pick(...eleven);
    await waitFor(() => expect(within(composer).getAllByTestId("room-composer-file")).toHaveLength(10));
    expect(composer.textContent).toContain("A message can carry at most 10 files.");
  });

  test("a send waits for uploads still running", async () => {
    const { composer, pick } = await mount();
    let finish;
    window.roomAPI.uploadFile.mockImplementationOnce(
      () => new Promise((resolve) => {
        finish = () => resolve({ file: { ...spec } });
      }),
    );
    await pick(new File(["abc"], "spec.md"));
    expect(within(composer).getByTestId("room-composer-file").getAttribute("data-state")).toBe("uploading");
    const textarea = composer.querySelector("textarea");
    fireEvent.change(textarea, { target: { value: "read this" } });
    await act(async () => {
      fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    });
    expect(window.roomAPI.postMessage).not.toHaveBeenCalled();
    await act(async () => finish());
    await waitFor(() =>
      expect(within(composer).getByTestId("room-composer-file").getAttribute("data-state")).toBe("ready"),
    );
    await act(async () => {
      fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    });
    expect(window.roomAPI.postMessage.mock.calls[0][1]).toMatchObject({
      text: "read this",
      attachments: [spec.file_id],
    });
  });

  test("a file in a message opens through the local file opener", async () => {
    await mount([
      ev(2, "message.posted", { kind: "message", text: "here", mentions: [], reply_to: null, attachments: [spec] }, "mem_c"),
    ]);
    const row = await screen.findByTestId("room-message");
    const card = within(row).getByTestId("room-file");
    expect(card.textContent).toContain("spec.md");
    expect(card.textContent).toContain("MD · 2.0 KB");
    await act(async () => {
      fireEvent.click(card);
    });
    expect(window.unchainAPI.openLocalFile).toHaveBeenCalledWith(spec.path);
  });
});
