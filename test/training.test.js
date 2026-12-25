import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Machine } from "../src/machine.js";

const setup = "shellie-example train_lm.py";
const launch = "torchrun --standalone --nproc_per_node=2 train_lm.py --steps ";
function guest(t, agent) {
  const dataDir = mkdtempSync(join(tmpdir(), "shellie-training-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return () => {
    const m = new Machine({ dataDir, agent });
    t.after(() => m.close());
    return m;
  };
}

test("training logs, step counts, metadata and resume agree across restarts", async (t) => {
  const calls = [];
  const open = guest(t, (input, signal, task) => {
    assert.ok(task.schema);
    const job = JSON.parse(input);
    calls.push(job);
    return JSON.stringify({
      losses: Array.from({ length: job.count }, (_, i) => 11 + (job.start + i) * 0.01),
    });
  });
  const first = open();
  await first.run(setup);
  const before = await first.run(launch + "3");
  assert.equal(before.exitCode, 0);
  const m = open();
  assert.equal((await m.run("cat metrics.jsonl")).stdout, before.stdout);
  const more = await m.run(launch + "5 --resume");
  assert.equal(more.exitCode, 0);
  const log = (await m.run("cat metrics.jsonl")).stdout;
  assert.equal(log, before.stdout + more.stdout);
  const rows = log.trimEnd().split("\n").map(JSON.parse);
  assert.deepEqual(
    rows.map((r) => [r.step, r.tokens]),
    [
      [1, 1024],
      [2, 2048],
      [3, 3072],
      [4, 4096],
      [5, 5120],
    ],
  );
  assert.deepEqual(JSON.parse((await m.run("cat checkpoint.json")).stdout), rows[4]);
  assert.deepEqual(JSON.parse((await m.run("cat checkpoint.pt")).stdout), {
    simulated: true,
    step: 5,
    world: 2,
    batch: 2,
  });
  const stat = (await m.run('stat -c "%n %s" metrics.jsonl checkpoint.pt checkpoint.json')).stdout;
  for (const name of ["metrics.jsonl", "checkpoint.pt", "checkpoint.json"]) {
    const bytes = Buffer.byteLength(m.inspect().files[m.home + "/" + name]);
    assert.ok(stat.includes(name + " " + bytes + "\n"));
  }
  const detail = await m.run("ls -l metrics.jsonl checkpoint.pt checkpoint.json");
  assert.equal(detail.stdout.trimEnd().split("\n").length, 3);
  assert.equal((await m.run(launch + "5 --resume")).stdout, "");
  assert.equal((await m.run("wc -l metrics.jsonl")).stdout, "5 metrics.jsonl\n");
  assert.deepEqual(calls, [
    { count: 3, start: 0, tokensPerStep: 1024 },
    { count: 2, start: 3, previousLoss: 11.02, tokensPerStep: 1024 },
  ]);
});

test("missing, incompatible or corrupted checkpoints and bad measurements never invent progress", async (t) => {
  const m = guest(t, () => JSON.stringify({ losses: [11.1002] }))();
  await m.run(setup);
  assert.equal((await m.run(setup)).exitCode, 1);
  assert.equal((await m.run(launch + "1 --resume")).exitCode, 1);
  assert.equal((await m.run(launch.replace("node=2", "node=9") + "1")).exitCode, 1);
  await assert.rejects(m.run(launch + "2"), /Invalid simulated losses/);
  assert.equal(m.inspect().files[m.home + "/metrics.jsonl"], undefined);
  const one = await m.run(launch + "1 --batch-size=3");
  assert.equal(JSON.parse(one.stdout).tokens, 1536);
  assert.equal((await m.run(launch + "2 --resume")).exitCode, 1);
  await m.run("echo bad > checkpoint.json");
  assert.equal((await m.run(launch + "2 --batch-size 3 --resume")).exitCode, 1);
  assert.equal((await m.run("cat metrics.jsonl")).stdout, one.stdout);
});

test("custom scripts are never treated as the bundled example", async (t) => {
  const m = guest(t, (input, signal, task) => {
    assert.equal(task, undefined);
    assert.equal(JSON.parse(input).command, launch + "3");
    return JSON.stringify({ stdout: "custom\n", stderr: "", exitCode: 0, edits: [] });
  })();
  await m.run(setup);
  await m.run("echo custom > train_lm.py");
  assert.equal((await m.run(launch + "3")).stdout, "custom\n");
  assert.equal(m.inspect().files[m.home + "/checkpoint.pt"], undefined);
});
