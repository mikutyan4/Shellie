import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { CreateMessageRequestSchema } from "@modelcontextprotocol/sdk/types.js";

test("MCP stdio transport uses client sampling and resumes a named session across restarts", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "shellie-mcp-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  for (const command of ["cd /tmp", "pwd", "unknowncmd", "echo $?", "missing-tool --version"]) {
    const client = new Client({ name: "test", version: "1" }, { capabilities: { sampling: {} } });
    client.setRequestHandler(CreateMessageRequestSchema, ({ params }) => {
      assert.equal(params.includeContext, "none");
      const snapshot = JSON.parse(params.messages[0].content.text);
      calls.push(snapshot.command);
      assert.equal(snapshot.command, command);
      assert.equal(snapshot.profile.gpu.count, 8);
      const turn = { stdout: "", stderr: "", exitCode: 127, edits: [] };
      assert.equal(snapshot.cwd, "/tmp");
      return {
        role: "assistant",
        model: "fixture",
        content: { type: "text", text: JSON.stringify(turn) },
      };
    });
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL("../src/cli.js", import.meta.url)), "mcp"],
      env: { SHELLIE_AGENT: "sampling", SHELLIE_DATA: dir },
    });
    try {
      await client.connect(transport);
      const { tools } = await client.listTools();
      assert.equal(tools[0].name, "terminal");
      const result = await client.callTool({ name: "terminal", arguments: { command, session: "x" } });
      assert.ok(!result.isError, result.content[0].text);
      const turn = result.structuredContent;
      assert.equal(turn.simulated, true);
      assert.equal(turn.cwd, "/tmp");
      assert.deepEqual(turn, JSON.parse(result.content[0].text));
      if (command === "pwd") assert.equal(turn.stdout, "/tmp\n");
      if (command === "echo $?") assert.equal(turn.stdout, "127\n");
      if (command === "unknowncmd" || command === "missing-tool --version") {
        assert.equal(turn.exitCode, 127);
        assert.equal(turn.stderr, "bash: " + command.split(" ")[0] + ": command not found\n");
      }
    } finally {
      await client.close();
    }
  }
  assert.deepEqual(calls, ["missing-tool --version"]);
});
