import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { localAgent } from "./agent.js";
import { Machine } from "./machine.js";
import { port, ready, startModel } from "./model.js";
import { serveSsh } from "./ssh.js";

const cli = fileURLToPath(new URL("./cli.js", import.meta.url));
const dataDir = mkdtempSync(join(tmpdir(), "shellie-demo-"));

async function throughMcp(...commands) {
  const client = new Client({ name: "shellie-demo", version: "1" });
  const transport = new StdioClientTransport({
    command: process.execPath, args: ["--disable-warning=ExperimentalWarning", cli, "mcp"],
    env: { SHELLIE_DATA: dataDir, SHELLIE_MODEL_PORT: String(port) },
  });
  try {
    await client.connect(transport);
    const results = [];
    for (const command of commands) {
      console.log(`MCP $ ${command}`);
      const result = await client.callTool({ name: "terminal", arguments: { command } }, undefined, { timeout: 250000 });
      if (result.isError) throw new Error(result.content[0].text);
      const output = result.structuredContent;
      assert.equal(output.simulated, true);
      assert.equal(output.exitCode, 0, output.stderr);
      if (output.stdout) console.log(output.stdout.trimEnd());
      results.push(output);
    }
    return results;
  } finally {
    await client.close();
  }
}

async function demo() {
  console.log("Shellie simulation · local model · temporary H100 profile");
  const [gpu, write] = await throughMcp(
    "python -c 'import torch; print(torch.cuda.device_count())'",
    "mkdir -p runs && cd runs && echo trial-89 > notes.md",
  );
  assert.equal(gpu.stdout.trim(), "8");
  assert.equal(write.cwd, "/home/researcher/runs");

  const machine = new Machine({ dataDir, agent: localAgent({ port }) });
  const { server, config } = await serveSsh(machine, dataDir, 0);
  try {
    assert.equal(machine.inspect().files["/home/researcher/runs/notes.md"], "trial-89\n");
    const command = "cat /home/researcher/runs/notes.md";
    console.log(`SSH $ ${command}`);
    const { stdout, stderr } = await promisify(execFile)("ssh", ["-F", config, "shellie", command], { timeout: 250000 });
    assert.match(stderr, /Shellie simulation/);
    assert.equal(stdout, "trial-89\n");
    console.log(stdout.trimEnd());
  } finally {
    server.close();
    machine.close();
  }

  console.log("Restarting MCP with the same saved machine…");
  const [read, cards] = await throughMcp("pwd; cat notes.md", "nvidia-smi --query-gpu=index,name,memory.total --format=csv,noheader");
  assert.equal(read.stdout, "/home/researcher/runs\ntrial-89\n");
  assert.equal(cards.stdout.trim().split("\n").length, 8);
  console.log("Passed · GPU count, filesystem, SSH and MCP restart");
}

let stop;
try {
  if (!await ready()) {
    console.log("Starting the offline model on CPU…");
    stop = await startModel();
  }
  await demo();
} finally {
  stop?.();
  rmSync(dataDir, { recursive: true, force: true });
}
