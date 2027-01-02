// The room client ships in the packaged app (0.2.1-rc.9 shipped without it).
// Agents run `node <path>/pupu-room.cjs`: a plain node cannot read inside
// app.asar, so the client and the one file it requires are unpacked beside
// the archive, and every path PuPu hands out points there. A wake or an
// invite whose client is not on disk fails as such, never as "no answer".

const path = require("path");
const os = require("os");
const fs = require("fs");
const http = require("http");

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

const ROOT = path.resolve(__dirname, "../../..");
const CLIENT = "scripts/agent-bridge/pupu-room.cjs";
const SCHEMA = "pupu.room.v1";

describe("the packaged app carries the room client outside app.asar", () => {
  const build = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).build;

  test("build.files packs scripts/agent-bridge and build.asarUnpack unpacks it", () => {
    expect(build.files).toContain("scripts/agent-bridge/**/*");
    expect(build.asarUnpack).toEqual(
      expect.arrayContaining(["scripts/agent-bridge/**", "electron/main/services/room/agent_skill.js"]),
    );
  });

  test("every file the client requires by relative path is unpacked with it", () => {
    const unpacked = (file) =>
      file.startsWith("scripts/agent-bridge/") || file === "electron/main/services/room/agent_skill.js";
    const seen = new Set();
    const walk = (rel) => {
      if (seen.has(rel)) return;
      seen.add(rel);
      expect(unpacked(rel)).toBe(true);
      const source = fs.readFileSync(path.join(ROOT, rel), "utf8");
      for (const match of source.matchAll(/require\(\s*["'](\.{1,2}\/[^"']+)["']\s*\)/g)) {
        walk(path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, rel)), match[1])).split(path.sep).join("/"));
      }
    };
    walk(CLIENT);
    expect([...seen].sort()).toEqual(["electron/main/services/room/agent_skill.js", CLIENT]);
  });
});

describeIfSqlite("room client path in a packaged layout", () => {
  let dir;
  let resources;
  let service;

  const boot = async () => {
    service = createRoomService({
      app: {
        getPath: () => path.join(dir, "userData"),
        getAppPath: () => path.join(resources, "app.asar"),
        getVersion: () => "0.0.0-test",
      },
      fs,
      path,
      sqlite,
      http,
      ownerQuietMs: 0,
    });
    await service.init();
    await service.ops.setBridgeEnabled({ schema: SCHEMA, enabled: true });
  };

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "pupu-client-pack-"));
    resources = path.join(dir, "PuPu.app", "Contents", "Resources");
    fs.mkdirSync(path.join(dir, "userData"), { recursive: true });
    // app.asar is a file the packaged main process reads; the client is not in it.
    fs.mkdirSync(resources, { recursive: true });
    fs.writeFileSync(path.join(resources, "app.asar"), "");
  });

  afterEach(() => {
    service?.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const seat = () => {
    const { room } = service.ops.createRoom({ schema: SCHEMA, name: "Pack", owner_display_name: "Owner" });
    const { member } = service.ops.addMember({
      schema: SCHEMA,
      room_id: room.room_id,
      member: { kind: "agent", display_name: "Claude", platform: "claude", management: "external" },
    });
    return { room, member };
  };

  test("the invite names the unpacked client, which a plain node can run", async () => {
    const unpackedClient = path.join(resources, "app.asar.unpacked", ...CLIENT.split("/"));
    fs.mkdirSync(path.dirname(unpackedClient), { recursive: true });
    fs.copyFileSync(path.join(ROOT, CLIENT), unpackedClient);
    await boot();
    const { room, member } = seat();
    const invite = service.ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: member.member_id });
    expect(invite.instruction).toContain(`node "${unpackedClient}" pair --endpoint`);
    expect(invite.instruction).not.toContain(path.join(resources, "app.asar", "scripts"));
  });

  test("with the client missing, no invite is made and the error says so", async () => {
    await boot();
    const { room, member } = seat();
    let error = null;
    try {
      service.ops.issueInvite({ schema: SCHEMA, room_id: room.room_id, member_id: member.member_id });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: "agent_client_missing" });
    expect(error.message).toContain(path.join(resources, "app.asar.unpacked", ...CLIENT.split("/")));
    expect(service.ops.listInvites({ schema: SCHEMA, room_id: room.room_id }).invites).toEqual([]);
  });
});
