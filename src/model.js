import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

export const port = process.env.SHELLIE_MODEL_PORT ?? 18473;

export async function ready() {
  const response = await fetch(`http://127.0.0.1:${Number(port)}/health`, {
    redirect: "error", signal: AbortSignal.timeout(1000),
  }).catch(() => null);
  return response?.ok;
}

// Launched explicitly by the operator or demo, never from a guest command.
export async function startModel() {
  if (existsSync(".env")) process.loadEnvFile(".env");
  const { SHELLIE_LLAMA_SERVER, SHELLIE_GGUF } = process.env;
  if (!SHELLIE_GGUF || !SHELLIE_LLAMA_SERVER) {
    throw new Error("Set SHELLIE_LLAMA_SERVER and SHELLIE_GGUF in .env first. See .env.example.");
  }
  const child = spawn(SHELLIE_LLAMA_SERVER, [
    "--offline", "-lv", "1", "-m", SHELLIE_GGUF, "--device", "none", "-ngl", "0",
    "--reasoning", "off", "-t", "6", "-c", "8192", "-np", "1",
    "--host", "127.0.0.1", "--port", String(port), "--no-ui", "--alias", "shellie-local",
  ], { stdio: ["ignore", "ignore", "inherit"] });
  let failure;
  child.on("error", error => { failure = error; });
  const stop = () => child.kill();
  process.once("exit", stop);
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  for (let i = 0; i < 120; i++) {
    if (failure) throw failure;
    if (child.exitCode !== null || child.signalCode) throw new Error("Local model stopped during startup.");
    if (await ready()) return stop;
    await delay(500);
  }
  stop();
  throw new Error("Timed out starting local model.");
}

if (import.meta.main) {
  await startModel();
  console.log(`Shellie model ready on 127.0.0.1:${port}`);
}
