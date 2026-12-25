import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { z } from "zod";

// Only this bundled, unmodified example has a known training contract.
// Neither a guest path nor the Python source is ever executed on the host.
const source = readFileSync(new URL("../examples/train_lm.py", import.meta.url), "utf8");
const fail = (reason) => ({ stdout: "", stderr: reason + "\n", exitCode: 1, edits: [] });
const success = (stdout = "", edits = []) => ({ stdout, stderr: "", exitCode: 0, edits });
const loss = z.number().min(0.0001).max(100);
const checkpoint = z.strictObject({
  simulated: z.literal(true),
  step: z.int().min(1).max(64),
  world: z.int().positive(),
  batch: z.int().positive(),
});
const instructions =
  "You simulate training losses for a 24-layer 1.4B causal decoder, synthetic next-token prediction. Return only JSON with a losses array of exactly count numbers in order, one cross entropy per new step. Starting near ln(50304) plus a small random initialization penalty, expect slight variation across fresh batches and no sudden convergence. Continue from previousLoss when provided. Round to four decimal places. No real computation.";

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function argumentsFor(command) {
  const launch =
    /^torchrun\s+--standalone\s+--nproc[-_]per[-_]node(?:=|\s+)(\d+)\s+(?:\.\/)?train_lm\.py((?:\s+[\w=-]+)*)$/.exec(
      command,
    );
  if (!launch) return;
  const args = { world: Number(launch[1]), batch: 2, resume: false };
  const rest = launch[2].trim().split(/\s+/);
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "--resume") args.resume = true;
    else {
      const flag = /^--(steps|batch-size)(?:=(\d+))?$/.exec(rest[i]);
      if (!flag) return;
      const value = flag[2] ?? rest[++i];
      if (!/^\d+$/.test(value)) return;
      args[flag[1] === "steps" ? "steps" : "batch"] = Number(value);
    }
  }
  if (args.steps !== undefined) return args;
}

function line(step, tokens, value) {
  return '{"step": ' + step + ', "tokens": ' + tokens + ', "loss": ' + value + "}\n";
}

export function training(snapshot, agent, signal) {
  const { command, files, cwd, profile } = snapshot;
  const read = (name) => files[posix.resolve(cwd, name)];
  const write = (name, value) => ({ op: "write", target: posix.resolve(cwd, name), value });
  if (command.trim() === "shellie-example train_lm.py") {
    if (read("train_lm.py") !== undefined) return fail("train_lm.py already exists");
    return success("", [write("train_lm.py", source)]);
  }
  const args = argumentsFor(command.trim());
  if (!args) return;
  if (read("train_lm.py") === undefined) return fail("train_lm.py: No such file or directory");
  if (read("train_lm.py") !== source) return;
  const { world, batch, resume, steps } = args;
  if (world < 1 || world > profile.gpu.count) return fail("RuntimeError: invalid device ordinal");
  if (batch < 1 || batch > 8 || steps < 1 || steps > 64)
    return fail("Shellie training example supports 1–64 steps and batch sizes 1–8");
  const perStep = world * batch * 256;
  let start = 0,
    previousLoss,
    log = "";
  if (resume) {
    const saved = checkpoint.safeParse(parse(read("checkpoint.pt")));
    if (!saved.success) return fail("Missing or invalid simulated checkpoint.pt");
    if (saved.data.world !== world || saved.data.batch !== batch)
      return fail("ValueError: checkpoint configuration mismatch");
    start = saved.data.step;
    log = read("metrics.jsonl") ?? "";
    const rows = log.split("\n");
    if (rows.pop() !== "" || rows.length !== start || rows.at(-1) + "\n" !== read("checkpoint.json"))
      return fail("Training log and checkpoint disagree");
    for (const [i, text] of rows.entries()) {
      const row = parse(text);
      if (row?.step !== i + 1 || row.tokens !== (i + 1) * perStep || !loss.safeParse(row.loss).success)
        return fail("Invalid training log");
      previousLoss = row.loss;
    }
    if (steps <= start) return success();
  }

  // The model supplies only the simulated measurements. Derive the console,
  // durable log and checkpoint together so they cannot contradict one another.
  const count = steps - start;
  const shape = z.strictObject({ losses: z.array(loss).length(count) });
  const task = { instructions, schema: z.toJSONSchema(shape, { target: "draft-7" }) };
  const input = JSON.stringify({ count, start, previousLoss, tokensPerStep: perStep });
  return agentLosses();

  async function agentLosses() {
    const raw = await agent(input, signal, task);
    signal.throwIfAborted();
    const result = shape.safeParse(typeof raw === "string" && raw.length < 8192 ? parse(raw) : null);
    if (!result.success) throw new Error("Invalid simulated losses. No training state saved.");
    let stdout = "",
      last;
    for (const [i, value] of result.data.losses.entries()) {
      const step = start + i + 1;
      last = line(step, step * perStep, Number(value.toFixed(4)));
      stdout += last;
    }
    return success(stdout, [
      write("metrics.jsonl", log + stdout),
      write("checkpoint.json", last),
      write("checkpoint.pt", JSON.stringify({ simulated: true, step: steps, world, batch }) + "\n"),
    ]);
  }
}
