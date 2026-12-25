import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import ssh2 from "ssh2";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Machine } from "../src/machine.js";
import { serveSsh } from "../src/ssh.js";

const run = promisify(execFile);
async function guest(t) {
  const dataDir = mkdtempSync(join(tmpdir(), "shellie-sftp-test-"));
  const password = "disposable";
  let m, endpoint;
  const clients = new Set();
  async function stop() {
    for (const client of clients) client.end();
    clients.clear();
    await endpoint.stop();
    m.close();
  }
  async function start() {
    m = new Machine({ dataDir, agent: () => assert.fail("unexpected inference") });
    endpoint = await serveSsh(m, dataDir, 0, Buffer.from(password));
  }
  await start();
  t.after(async () => {
    await stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  async function open() {
    const client = new ssh2.Client();
    clients.add(client);
    client.connect({
      host: "127.0.0.1",
      port: endpoint.server.address().port,
      username: "researcher",
      password,
    });
    await once(client, "ready");
    const sftp = await promisify(client.sftp.bind(client))();
    return (name, ...args) => promisify(sftp[name].bind(sftp))(...args);
  }
  return {
    dataDir,
    open,
    ssh: async (command) =>
      (await run("ssh", ["-F", endpoint.config, "shellie", command], { timeout: 5000 })).stdout,
    batch: async (commands) => {
      writeFileSync(join(dataDir, "batch"), commands.join("\n") + "\n");
      return (
        await run("sftp", ["-b", "batch", "-F", endpoint.config, "shellie"], {
          cwd: dataDir,
          timeout: 5000,
        })
      ).stdout;
    },
    restart: async () => {
      await stop();
      await start();
    },
    inspect: () => m.inspect(),
  };
}

test("OpenSSH SFTP, terminal and MCP share source and output after a restart", async (t) => {
  const g = await guest(t);
  const source = 'print("Hello, 世界")\n';
  writeFileSync(join(g.dataDir, "source.py"), source);
  const list = await g.batch([
    "pwd",
    "mkdir project",
    "put source.py project/new.py",
    "rename project/new.py project/main.py",
    "ls -l project",
    "get project/main.py received.py",
  ]);
  assert.match(list, /\/home\/researcher/);
  assert.match(list, /main.py/);
  assert.equal(readFileSync(join(g.dataDir, "received.py"), "utf8"), source);
  assert.equal(await g.ssh("cd project && python3 main.py > out.txt && cat out.txt"), "Hello, 世界\n");
  const mcp = new Client({ name: "sftp-test", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../src/cli.js", import.meta.url)), "mcp"],
    env: { SHELLIE_DATA: g.dataDir, SHELLIE_AGENT: "sampling" },
  });
  try {
    await mcp.connect(transport);
    const result = await mcp.callTool({
      name: "terminal",
      arguments: { command: "cat project/main.py; echo mcp >> project/out.txt" },
    });
    assert.equal(result.structuredContent.stdout, source);
  } finally {
    await mcp.close();
  }
  await g.restart();
  const api = await g.open();
  assert.equal((await api("readFile", "project/out.txt")).toString(), "Hello, 世界\nmcp\n");
  await api("writeFile", "project/main.py", 'print("updated")\n');
  assert.equal(await g.ssh("python project/main.py"), "updated\n");
});

test("SFTP byte offsets, staging, atomic replace, attributes, directory moves and deletion", async (t) => {
  const g = await guest(t);
  const s = await g.open();
  assert.equal(await s("realpath", "."), "/home/researcher");
  await s("mkdir", "dir");
  const handle = await s("open", "dir/.new", "wx");
  assert.equal((await s("lstat", "dir/.new")).size, 0);
  const bytes = Buffer.from("a😊b\n");
  await s("write", handle, bytes, 0, 2, 0);
  assert.equal(g.inspect().files["/home/researcher/dir/.new"], undefined);
  await s("write", handle, bytes, 2, bytes.length - 2, 2);
  assert.equal((await s("fstat", handle)).size, bytes.length);
  await s("close", handle);
  await s("writeFile", "dir/data", "previous");
  await s("rename", "dir/.new", "dir/data");
  await s("chmod", "dir/data", 0o600);
  await s("rename", "dir", "folder");
  assert.match(await g.ssh("ls -l folder/data"), /^-rw-------.*7 /);
  assert.deepEqual(await s("readFile", "folder/data"), bytes);
  await s("appendFile", "folder/data", "ok");
  assert.equal(await g.ssh("cat folder/data"), "a😊b\nok");
  await s("setstat", "folder/data", { size: 5 });
  assert.equal(await g.ssh("cat folder/data"), "a😊");
  await assert.rejects(s("rmdir", "folder"), /not empty/);
  await s("unlink", "folder/data");
  await s("rmdir", "folder");
  await assert.rejects(s("stat", "folder"), { code: 2 });
});

test("SFTP rejects stale writes, oversized or binary edits, invalid handles and unsafe paths", async (t) => {
  const g = await guest(t);
  const s = await g.open();
  await s("writeFile", "note", "v1");
  const fd = await s("open", "note", "w");
  await s("write", fd, Buffer.from("old"), 0, 3, 0);
  assert.equal(await g.ssh("cat note"), "v1");
  await g.ssh("echo current > note");
  await assert.rejects(s("close", fd), /changed/);
  await assert.rejects(s("close", fd), /handle/);
  await assert.rejects(s("open", "note", "wx"), /exists/);
  await assert.rejects(s("writeFile", "note", "x".repeat(8193)), /limit/);
  await assert.rejects(s("writeFile", "note", Buffer.from([255, 0])), /UTF-8/);
  assert.equal(await g.ssh("cat note"), "current\n");
  for (const path of ["../../etc/passwd", "/home/researcher/../../usr/bin/file", "/home", "/"]) {
    await assert.rejects(s("open", path, "w"), { code: 3 });
  }
  await assert.rejects(s("readFile", join(g.dataDir, "host_key")), { code: 2 });
  await assert.rejects(s("symlink", "note", "link"), { code: 8 });
  await s("writeFile", "demo 你好.py", 'print("saved")');
  assert.equal(await g.ssh('python3 "demo 你好.py"'), "saved\n");
  assert.equal(await g.ssh('cat "demo 你好.py"'), 'print("saved")');
});
