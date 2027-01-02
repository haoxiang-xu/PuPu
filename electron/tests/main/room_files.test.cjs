// #588 BC-014 / SEQ-014: files in a room message. Owner IPC uploads bytes to
// Main, a message names them, readers (the owner's view and agents through
// the Agent Bridge) get each file's path on this computer.

const path = require("path");
const os = require("os");
const fs = require("fs");
require("./room_agent_env.cjs");
const http = require("http");
const v8 = require("v8");

let sqlite = null;
try {
  sqlite = require("node:sqlite");
} catch (_error) {
  sqlite = null;
}
if (!sqlite && typeof process.getBuiltinModule === "function") {
  try {
    sqlite = process.getBuiltinModule("node:sqlite");
  } catch (_error) {
    sqlite = null;
  }
}
const describeIfSqlite = sqlite ? describe : describe.skip;

const { createRoomService } = require("../../main/services/room/service");
const { STAGED_FILE_TTL_MS } = require("../../main/services/room/store");
const { LIMITS } = require("../../main/services/room/validate");
const client = require("../../../scripts/agent-bridge/pupu-room.cjs");

const SCHEMA = "pupu.room.v1";
// What Electron IPC does to a payload: the structured-clone algorithm.
const clone = (value) => v8.deserialize(v8.serialize(value));
const bytesOf = (text) => new Uint8Array(Buffer.from(text, "utf8"));

const FILE_KEYS = ["file_id", "mime", "name", "path", "size"];
const ATTACHMENT_LOG_KEYS = ["file_id", "mime", "name", "size"];

const codeOf = async (fn) => {
  try {
    await fn();
  } catch (error) {
    return error.code;
  }
  throw new Error("expected a failure");
};

describeIfSqlite("room files (#588 BC-014 / SEQ-014)", () => {
  let dir;
  let clock;
  let service;
  let ops;
  let room;
  let codex;
  const prevHome = process.env.PUPU_AGENT_BRIDGE_HOME;

  const app = () => ({
    getPath: () => dir,
    getAppPath: () => path.resolve(__dirname, "../../.."),
    getVersion: () => "0.0.0-test",
  });
  const start = async () => {
    service = createRoomService({ app: app(), fs, path, sqlite, http, ownerQuietMs: 0, now: () => clock });
    await service.init();
    ops = service.ops;
  };
  const upload = (name, text, mime) =>
    ops.uploadFile(
      clone({
        schema: SCHEMA,
        room_id: room.room_id,
        file: { name, bytes: bytesOf(text), ...(mime === undefined ? {} : { mime }) },
      }),
    ).file;
  const post = (message) =>
    ops.postMessage(clone({ schema: SCHEMA, room_id: room.room_id, message }));
  const read = () => ops.readEvents({ schema: SCHEMA, room_id: room.room_id }).events;

  beforeEach(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-room-files-"));
    process.env.PUPU_AGENT_BRIDGE_HOME = path.join(dir, "client-home");
    clock = 1_800_000_000_000;
    await start();
    ({ room } = ops.createRoom({ schema: SCHEMA, name: "Review", owner_display_name: "Haoxiang" }));
    codex = ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Codex", platform: "codex", management: "external" },
    }).member;
  });

  afterEach(() => {
    service.close();
    if (prevHome === undefined) delete process.env.PUPU_AGENT_BRIDGE_HOME;
    else process.env.PUPU_AGENT_BRIDGE_HOME = prevHome;
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("AC-001: an upload stores the bytes under its own folder and answers a closed shape", () => {
    const file = upload("notes.md", "# hi", "text/markdown");
    expect(Object.keys(file).sort()).toEqual(FILE_KEYS);
    expect(file).toMatchObject({ name: "notes.md", size: 4, mime: "text/markdown" });
    expect(file.file_id).toMatch(/^file_[0-9a-f]{24}$/);
    expect(file.path).toBe(path.join(dir, "room-files", room.room_id, file.file_id, "notes.md"));
    expect(fs.readFileSync(file.path, "utf8")).toBe("# hi");
    // No mime: a generic one. A file is no news until a message carries it.
    expect(upload("blob", "x").mime).toBe("application/octet-stream");
    expect(read().some((e) => e.type === "message.posted")).toBe(false);
  });

  test("AC-002: a picked name cannot leave its folder", () => {
    for (const [name, expected] of [
      ["../../escape.txt", "escape.txt"],
      ["..\\..\\win.txt", "win.txt"],
      ["..", "file"],
      ["CON.txt", "_CON.txt"],
      ["a:b?.pdf", "a_b_.pdf"],
    ]) {
      const file = upload(name, "x");
      expect(file.name).toBe(expected);
      expect(path.dirname(file.path)).toBe(path.join(dir, "room-files", room.room_id, file.file_id));
    }
  });

  test("AC-003: the upload envelope is CLOSED and bounded", async () => {
    const base = { schema: SCHEMA, room_id: room.room_id };
    expect(await codeOf(() => ops.uploadFile({ ...base, file: { name: "a", bytes: bytesOf("x"), path: "/etc/passwd" } }))).toBe("unknown_field");
    expect(await codeOf(() => ops.uploadFile({ ...base, extra: 1, file: { name: "a", bytes: bytesOf("x") } }))).toBe("unknown_field");
    expect(await codeOf(() => ops.uploadFile({ ...base, file: { name: "a" } }))).toBe("missing_field");
    expect(await codeOf(() => ops.uploadFile({ ...base, file: { name: "a", bytes: "aGk=" } }))).toBe("invalid_field");
    expect(await codeOf(() => ops.uploadFile({ ...base, file: { name: "a", bytes: [1, 2] } }))).toBe("invalid_field");
    expect(await codeOf(() => ops.uploadFile({ ...base, file: { name: "a", mime: "not a type", bytes: bytesOf("x") } }))).toBe("invalid_field");
    expect(
      await codeOf(() =>
        ops.uploadFile({ ...base, file: { name: "big", bytes: new Uint8Array(LIMITS.FILE_BYTES + 1) } }),
      ),
    ).toBe("file_too_large");
    expect(await codeOf(() => ops.uploadFile({ ...base, room_id: "room_" + "0".repeat(24), file: { name: "a", bytes: bytesOf("x") } }))).toBe("room_not_found");
    // Nothing was left behind by a refused upload.
    const roomDir = path.join(dir, "room-files", room.room_id);
    expect(fs.existsSync(roomDir) ? fs.readdirSync(roomDir) : []).toEqual([]);
  });

  test("AC-004: a message carries its files; every read adds the path, the log does not", () => {
    const a = upload("plan.pdf", "%PDF", "application/pdf");
    const b = upload("log.txt", "line");
    const { event } = post({ client_message_id: "m-1", text: "", attachments: [a.file_id, b.file_id] });
    expect(event.payload.text).toBe("");
    expect(event.payload.attachments.map((x) => Object.keys(x).sort())).toEqual([FILE_KEYS, FILE_KEYS]);
    expect(event.payload.attachments.map((x) => x.path)).toEqual([a.path, b.path]);
    const [logged] = read().filter((e) => e.type === "message.posted");
    expect(logged.payload.attachments).toEqual(event.payload.attachments);
    // The stored payload has no path in it.
    const db = new sqlite.DatabaseSync(path.join(dir, "rooms.db"));
    const stored = JSON.parse(db.prepare("SELECT payload FROM room_events WHERE seq = ?").get(event.seq).payload);
    db.close();
    expect(stored.attachments.map((x) => Object.keys(x).sort())).toEqual([ATTACHMENT_LOG_KEYS, ATTACHMENT_LOG_KEYS]);
    // A plain message keeps its shape.
    const plain = post({ client_message_id: "m-2", text: "hi" }).event;
    expect(plain.payload).not.toHaveProperty("attachments");
  });

  test("AC-005: attachments are checked against who uploaded what, once each", async () => {
    const mine = upload("a.txt", "a");
    // No words and no files is still refused.
    expect(await codeOf(() => post({ client_message_id: "e-1", text: "" }))).toBe("invalid_field");
    expect(await codeOf(() => post({ client_message_id: "e-2", text: "x", attachments: [] }))).toBe("invalid_field");
    expect(await codeOf(() => post({ client_message_id: "e-3", text: "x", attachments: [mine.file_id, mine.file_id] }))).toBe("invalid_field");
    expect(await codeOf(() => post({ client_message_id: "e-4", text: "x", attachments: ["file_" + "0".repeat(24)] }))).toBe("invalid_attachment");
    expect(await codeOf(() => post({ client_message_id: "e-5", text: "x", attachments: ["../etc"] }))).toBe("invalid_field");
    expect(
      await codeOf(() =>
        post({ client_message_id: "e-6", text: "x", attachments: Array.from({ length: LIMITS.ATTACHMENTS + 1 }, () => mine.file_id) }),
      ),
    ).toBe("invalid_field");
    // An agent cannot send the owner's file as its own.
    const store = service._getStore();
    expect(await codeOf(() => store.postMessage(room.room_id, codex.member_id, { client_message_id: "c-1", text: "x", attachments: [mine.file_id] }))).toBe("invalid_attachment");
    // A file from another room is unknown here.
    const { room: other } = ops.createRoom({ schema: SCHEMA, name: "Other" });
    const elsewhere = ops.uploadFile(clone({ schema: SCHEMA, room_id: other.room_id, file: { name: "o.txt", bytes: bytesOf("o") } })).file;
    expect(await codeOf(() => post({ client_message_id: "e-7", text: "x", attachments: [elsewhere.file_id] }))).toBe("invalid_attachment");

    const first = post({ client_message_id: "ok-1", text: "see", attachments: [mine.file_id] });
    // The same send again lands once.
    const retry = post({ client_message_id: "ok-1", text: "see", attachments: [mine.file_id] });
    expect(retry.duplicate).toBe(true);
    expect(retry.event.seq).toBe(first.event.seq);
    // The file cannot travel in a second message.
    expect(await codeOf(() => post({ client_message_id: "ok-2", text: "again", attachments: [mine.file_id] }))).toBe("invalid_attachment");
  });

  test("AC-006: a file taken back before sending is gone; a sent one stays", async () => {
    const draft = upload("draft.txt", "d");
    expect(ops.discardFile({ schema: SCHEMA, room_id: room.room_id, file_id: draft.file_id })).toEqual({
      file_id: draft.file_id,
      discarded: true,
    });
    expect(fs.existsSync(path.dirname(draft.path))).toBe(false);
    expect(await codeOf(() => post({ client_message_id: "d-1", text: "x", attachments: [draft.file_id] }))).toBe("invalid_attachment");
    const sent = upload("sent.txt", "s");
    post({ client_message_id: "d-2", text: "x", attachments: [sent.file_id] });
    expect(await codeOf(() => ops.discardFile({ schema: SCHEMA, room_id: room.room_id, file_id: sent.file_id }))).toBe("file_sent");
    expect(fs.existsSync(sent.path)).toBe(true);
    expect(await codeOf(() => ops.discardFile({ schema: SCHEMA, room_id: room.room_id, file_id: "nope" }))).toBe("invalid_field");
  });

  test("SEQ-014: after a cold restart the message still has its files; unsent ones expire; deleting the room removes them", async () => {
    const sent = upload("report.csv", "a,b");
    post({ client_message_id: "r-1", text: "data", attachments: [sent.file_id] });
    const older = upload("older.txt", "o");
    clock += 1000;
    const newer = upload("newer.txt", "n");
    // Restart just past the older unsent upload's TTL, not the newer one's.
    service.close();
    clock = 1_800_000_000_000 + STAGED_FILE_TTL_MS + 500;
    await start();
    const [msg] = read().filter((e) => e.type === "message.posted");
    expect(msg.payload.attachments[0].path).toBe(sent.path);
    expect(fs.readFileSync(sent.path, "utf8")).toBe("a,b");
    expect(fs.existsSync(older.path)).toBe(false);
    expect(fs.existsSync(newer.path)).toBe(true);
    const roomDir = path.join(dir, "room-files", room.room_id);
    ops.deleteRoom({ schema: SCHEMA, room_id: room.room_id });
    expect(fs.existsSync(roomDir)).toBe(false);
  });

  test("BC-014: an agent reads the owner's files through the real Bridge and CLI", async () => {
    const status = await ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
    const origin = new URL(status.endpoint).origin;
    const { code } = ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: codex.member_id });
    await client.run(["pair", "--endpoint", origin, "--code", code, "--profile", "codex"]);
    const hello = await client.run(["hello", "--endpoint", origin]);
    expect(hello.capabilities).toContain("attachments");
    expect(hello.unsupported).not.toContain("attachments");

    const file = upload("spec.md", "# spec", "text/markdown");
    const { event } = post({ client_message_id: "b-1", text: "", attachments: [file.file_id], mentions: [codex.member_id] });
    const page = await client.run(["read", "--profile", "codex"]);
    const got = page.events.find((e) => e.seq === event.seq);
    expect(got.payload.attachments).toEqual([
      { file_id: file.file_id, name: "spec.md", size: 6, mime: "text/markdown", path: file.path },
    ]);
    expect(fs.readFileSync(got.payload.attachments[0].path, "utf8")).toBe("# spec");
    // An agent cannot name a file in its own message: it never uploaded one.
    let refused = null;
    {
      const body = JSON.stringify({ client_message_id: "a-1", text: "x", attachments: [file.file_id] });
      const credential = JSON.parse(
        fs.readFileSync(path.join(dir, "client-home", "profiles", "codex.json"), "utf8"),
      ).credential;
      refused = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: "127.0.0.1",
            port: Number(new URL(origin).port),
            method: "POST",
            path: `/agent-bridge/v1/rooms/${room.room_id}/messages`,
            headers: {
              "Content-Type": "application/json",
              "Content-Length": Buffer.byteLength(body),
              "Agent-Bridge-Version": "1",
              Authorization: `Bearer ${credential}`,
            },
          },
          (res) => {
            const chunks = [];
            res.on("data", (c) => chunks.push(c));
            res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) }));
          },
        );
        req.on("error", reject);
        req.write(body);
        req.end();
      });
    }
    expect(refused.status).toBe(400);
    expect(refused.body.error.code).toBe("invalid_attachment");
  });
});
