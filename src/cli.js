#!/usr/bin/env node
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Machine } from "./machine.js";
import { localAgent } from "./agent.js";

const env = process.env;
const dataDir = resolve(env.SHELLIE_DATA || fileURLToPath(new URL("../.shellie", import.meta.url)));

async function main([mode = "mcp", ...args]) {
  if (!["mcp", "ssh", "run", "inspect"].includes(mode) || (mode === "run" && !args.length)) {
    console.error('Usage: shellie [mcp | ssh | run "command" | inspect]');
    process.exitCode = 2;
    return;
  }
  const machine = new Machine({
    dataDir, profilePath: env.SHELLIE_PROFILE,
    agent: localAgent({ port: env.SHELLIE_MODEL_PORT, model: env.SHELLIE_MODEL }),
  });
  if (mode === "mcp") {
    const { serveMcp } = await import("./mcp.js");
    await serveMcp(machine, env.SHELLIE_AGENT === "sampling");
  } else if (mode === "ssh") {
    const { serveSsh } = await import("./ssh.js");
    const { config } = await serveSsh(machine, dataDir, Number(env.SHELLIE_SSH_PORT ?? 2222));
    console.log(`Shellie simulation ready. Connect with\nssh -F "${config}" shellie`);
  } else {
    try {
      const result = mode === "inspect" ? machine.inspect() : await machine.run(args.join(" "));
      console.log(JSON.stringify(result, null, 2));
      process.exitCode = result.exitCode ?? 0;
    } finally {
      machine.close();
    }
  }
}

main(process.argv.slice(2)).catch(error => {
  console.error("shellie:", error.message);
  process.exitCode = 1;
});
