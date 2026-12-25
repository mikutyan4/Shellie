import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { defaultProfile, Machine } from "../src/machine.js";

function setup(t) {
  const dataDir = mkdtempSync(join(tmpdir(), "shellie-unit-"));
  const connections = new Set();
  function open(agent, profilePath) {
    const m = new Machine({ dataDir, agent, profilePath });
    connections.add(m);
    return m;
  }
  t.after(() => {
    for (const m of connections) m.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return { dataDir, open };
}

const success = (stdout = "", edits = []) => JSON.stringify({ stdout, stderr: "", exitCode: 0, edits });
const edit = (op, target, value = "") => ({ op, target, value });

test("persistent files and machine facts, private shell variables and working directories", async (t) => {
  const { open } = setup(t);
  const writer = open(() =>
    success("", [
      edit("mkdir", "runs"),
      edit("cd", "./runs"),
      edit("write", "note.md", "trial-42\n"),
      edit("set", "JOB", "42"),
      edit("remember", "pid:42", "trainer using GPU 3"),
    ]),
  );
  await writer.run("start a job", "alice");
  const reader = open((input) => {
    const state = JSON.parse(input);
    assert.equal(state.files["/home/researcher/runs/note.md"], "trial-42\n");
    assert.equal(state.facts["pid:42"], "trainer using GPU 3");
    assert.equal(state.env.JOB, state.cwd.endsWith("/runs") ? "42" : undefined);
    assert.equal(state.sessions, undefined);
    return success(state.cwd + "\n");
  });
  assert.equal((await reader.run("bash -c pwd", "alice")).stdout, "/home/researcher/runs\n");
  assert.equal((await reader.run("bash -c pwd", "bob")).stdout, "/home/researcher\n");
  assert.equal((await reader.run("bash -c pwd", reader.newSession())).revision, 4);
  assert.deepEqual(Object.keys(writer.inspect().sessions), ["alice", "bob"]);
});

test("absolute paths and traversal from the model only change virtual files", async (t) => {
  const { open, dataDir } = setup(t);
  const hostPath = join(dataDir, "host-canary");
  const m = open(() => success("", [edit("write", "../../.." + hostPath, "guest")]));
  await m.run("model-write " + hostPath);
  assert.equal(m.inspect().files[hostPath], "guest");
  assert.equal(existsSync(hostPath), false);
});

test("a bad edit, wrong schema or invalid JSON rolls back the entire turn", async (t) => {
  const { open } = setup(t);
  const write = edit("write", "/tmp/a", "new");
  const m = open();
  for (const invalid of [
    "{",
    "{}",
    success("", [write, edit("remove", "/")]),
    success("", [write, edit("exec", "/tmp/a")]),
    success("", [write, edit("set", "__proto__", "oops")]),
    success("", [write, edit("write", "/tmp/a/b", "impossible")]),
    success("", [write, edit("write", "b", "a".repeat(8192)), edit("write", "c", "b".repeat(8192))]),
  ]) {
    m.agent = () => invalid;
    await assert.rejects(m.run("bash -c simulate"));
    assert.equal(m.inspect().revision, 0);
    assert.equal(m.inspect().files["/tmp/a"], undefined);
  }
});

test("cancellation before commit does not change the machine", async (t) => {
  const { open } = setup(t);
  const controller = new AbortController();
  const m = open(() => {
    controller.abort();
    return success("", [edit("cd", "/tmp")]);
  });
  await assert.rejects(m.run("model-cd /tmp", "main", controller.signal), { name: "AbortError" });
  assert.equal(m.inspect().revision, 0);
});

test("simultaneous processes cannot overwrite a more recent result", async (t) => {
  const { open } = setup(t);
  const winner = open(() => success("", [edit("write", "a", "new")]));
  const stale = open(async () => {
    await winner.run("write newer data");
    return success("", [edit("write", "a", "stale")]);
  });
  await assert.rejects(stale.run("slow command"), /Machine changed/);
  assert.equal(stale.inspect().files["/home/researcher/a"], "new");
});

test("a custom GPU profile is consistent across probes and pinned to its state", async (t) => {
  const { open, dataDir } = setup(t);
  const profilePath = join(dataDir, "custom.json");
  const profile = JSON.parse(readFileSync(defaultProfile));
  Object.assign(profile.gpu, { count: 2, name: "Test GPU", memoryMiB: 777 });
  writeFileSync(profilePath, JSON.stringify(profile));
  const m = open(noModel, profilePath);
  const turn = await m.run(
    "nvidia-smi --query-gpu=index,name,memory.total --format=csv,noheader,nounits",
  );
  assert.equal(turn.stdout, "0, Test GPU, 777\n1, Test GPU, 777\n");
  assert.equal(m.inspect().files["/tmp"], null);
  assert.equal((await m.run("nvidia-smi -L | wc -l")).stdout, "2\n");
  assert.throws(() => open(), /Profile differs/);
});

function noModel() {
  assert.fail("This command must not invoke a model");
}

test("compound hardware probes keep CPU, memory, disk and CUDA outputs separate", async (t) => {
  const { open } = setup(t);
  const m = open(noModel);
  const output = await m.run("nproc; free -g | head -2; df -h /; nvcc --version | tail -2");
  const lines = output.stdout.trimEnd().split("\n");
  assert.equal(lines.length, 7);
  assert.equal(lines[0], "192");
  assert.match(lines[2], /^Mem:\s+1024\s/);
  assert.match(lines[4], /^\/dev\/\S+\s+3\.8T\s+.*% \/$/);
  assert.match(lines[5], /release 12\.4,/);
  const swap = (await m.run("free -g | tail -1")).stdout;
  assert.equal(swap.trim().split(/\s+/).length, 4);
  assert.equal((await m.run("nvidia-smi -L | wc -l")).stdout, "8\n");
});

test("redirects, appends, numbered lines and counts observe a single saved file across logins", async (t) => {
  const { open } = setup(t);
  const m = open(noModel);
  assert.equal(
    (await m.run('echo "lime-942" > fruit.txt; cat fruit.txt', m.newSession())).stdout,
    "lime-942\n",
  );
  const next = await m.run('echo "pear-173" >> fruit.txt; cat -n fruit.txt', m.newSession());
  assert.equal(next.stdout, "     1\tlime-942\n     2\tpear-173\n");
  const reader = open(noModel);
  const read = await reader.run("wc -lc fruit.txt; cat fruit.txt", reader.newSession());
  assert.equal(read.stdout, "2 18 fruit.txt\nlime-942\npear-173\n");
  assert.equal((await reader.run("cat fruit.txt | tail -n 1")).stdout, "pear-173\n");
  assert.equal(
    (await reader.run("printf '%s\\n' 'é' >> fruit.txt && wc -mc fruit.txt")).stdout,
    "20 21 fruit.txt\n",
  );
  assert.equal(
    (await reader.run("echo -n short > fruit.txt; wc -lc fruit.txt")).stdout,
    "0 5 fruit.txt\n",
  );
});

test("simple commands use saved state directly with no model calls", async (t) => {
  const { open } = setup(t);
  const m = open(noModel);
  const hello = await m.run("hello");
  assert.equal(hello.exitCode, 127);
  assert.equal(hello.stderr, "bash: hello: command not found\n");
  assert.equal((await m.run("echo $?")).stdout, "127\n");
  assert.equal((await m.run("ls")).stdout, "");
  await m.run("mkdir -p one/two && cd one/two && touch .hidden && echo old > message");
  await m.run("echo new >> message");
  assert.equal((await m.run("ls; ls -A")).stdout, "message\n.hidden\nmessage\n");
  assert.equal(
    (await m.run("echo $PWD; echo $USER; cat message")).stdout,
    "/home/researcher/one/two\nresearcher\nold\nnew\n",
  );
  assert.match((await m.run("ls -lah")).stdout, /-rw-r--r--.*8 .* message\n/);
  assert.equal((await m.run('stat -c "%n %s" .hidden message')).stdout, ".hidden 0\nmessage 8\n");
  assert.equal((await m.run("head -n 1 message")).stdout, "old\n");
  assert.equal((await m.run("rm .hidden; ls -A")).stdout, "message\n");
  assert.equal((await m.run("cat missing")).exitCode, 1);
  assert.equal((await m.run("cd missing && echo no > bad; pwd")).stdout, "/home/researcher/one/two\n");
  assert.equal((await m.run("ls")).stdout, "message\n");
  assert.equal((await m.run("cd; ls one")).stdout, "two\n");
  assert.equal((await m.run("echo 'a; b && c | d'")).stdout, "a; b && c | d\n");
  assert.equal((await m.run("vim file")).exitCode, 1);
  await assert.rejects(m.run("touch abort", "main", AbortSignal.abort()), { name: "AbortError" });
  assert.equal(m.inspect().files["/home/researcher/abort"], undefined);
});

test("unsupported commands fall back once without partial state changes", async (t) => {
  const { open } = setup(t);
  let calls = 0;
  const m = open((input) => {
    calls++;
    const snapshot = JSON.parse(input);
    assert.equal(snapshot.files["/home/researcher/note"], undefined);
    assert.equal(snapshot.cwd, "/home/researcher");
    return success("generated\n");
  });
  assert.equal((await m.run("echo test > note && cd /tmp && custom --read")).stdout, "generated\n");
  assert.equal(calls, 1);
  assert.equal(m.inspect().files["/home/researcher/note"], undefined);
});

test("an editor save checks the file and preserves unrelated concurrent changes", async (t) => {
  const { open } = setup(t);
  const editor = open(noModel);
  const other = open(noModel);
  const path = editor.home + "/file";
  await other.run("echo other > file");
  assert.throws(() => editor.saveFile(path, undefined, "draft"), /changed/);
  await other.run("echo keep > separate");
  editor.saveFile(path, "other\n", "saved\n");
  assert.equal((await other.run("cat file separate")).stdout, "saved\nkeep\n");
  assert.throws(() => editor.saveFile(path, "saved\n", "x".repeat(8193)), /limit/);
  assert.equal((await other.run("cat file")).stdout, "saved\n");
});

test("plain idle GPU status uses the guest profile", async (t) => {
  const m = setup(t).open(noModel);
  const table = (await m.run("nvidia-smi")).stdout;
  assert.match(table, /CUDA Version: 12\.4/);
  assert.equal(table.match(/NVIDIA H100 80GB HBM3/g).length, 8);
  assert.equal(table.match(/81559MiB/g).length, 8);
});

test("redirects capture simulated script output and respect other file edits", async (t) => {
  const m = setup(t).open((input) => {
    const req = JSON.parse(input);
    assert.equal(req.command, "python3 job.py");
    assert.equal(req.files["/home/researcher/job.py"], "print(2 + 3)\n");
    return success("5\n", [edit("write", "side.txt", "done")]);
  });
  await m.run("echo 'print(2 + 3)' > job.py");
  const run = await m.run("python3 job.py > report.txt");
  assert.equal(run.stdout, "");
  assert.equal(run.exitCode, 0);
  await m.run("python3 job.py >> report.txt");
  assert.equal((await m.run("cat report.txt side.txt")).stdout, "5\n5\ndone");
});

test("unrecognized command names fail immediately, preserve the working directory and set $?", async (t) => {
  const m = setup(t).open(noModel);
  await m.run("cd /home");
  for (const name of ["asdfadf", "no-such-program-332", "lss", "___oops", "abc.xyz"]) {
    const turn = await m.run(name);
    assert.equal(turn.stderr, "bash: " + name + ": command not found\n");
    assert.equal(turn.exitCode, 127);
    assert.equal(turn.stdout, "");
    assert.equal(turn.cwd, "/home");
    assert.equal((await m.run("echo $?")).stdout, "127\n");
  }
  const result = await m.run("asdfadf && touch bad; echo $?; pwd");
  assert.equal(result.stdout, "127\n/home\n");
  assert.equal(result.stderr, "bash: asdfadf: command not found\n");
  assert.equal(m.inspect().files["/home/bad"], undefined);
  assert.equal((await m.run("cd nonexistent")).exitCode, 1);
  assert.match((await m.run("mkdir")).stderr, /missing operand/);
  assert.equal((await m.run("true")).stderr, "");
  assert.equal((await m.run("false")).stderr, "");
});

test("custom commands, installed tools and virtual PATH entries still reach the simulator", async (t) => {
  const { open, dataDir } = setup(t);
  const profile = JSON.parse(readFileSync(defaultProfile));
  profile.software.trainer = "1.0";
  const file = join(dataDir, "software.json");
  writeFileSync(file, JSON.stringify(profile));
  const m = open((input) => {
    const { command } = JSON.parse(input);
    if (command === "pip install mytool")
      return success("", [
        edit("remember", "package:mytool", "1"),
        edit("write", "/usr/local/bin/report", "#!/bin/sh"),
      ]);
    return success(command + "\n");
  }, file);
  await m.run("pip install mytool");
  for (const name of ["trainer", "mytool", "report", "git", "python", "top"])
    assert.equal((await m.run(name)).stdout, name + "\n");
});

test("a silent model status 127 gets a diagnostic without overwriting existing errors or redirects", async (t) => {
  const m = setup(t).open((input) =>
    JSON.stringify({
      exitCode: 127,
      stdout: "",
      stderr: JSON.parse(input).command === "custom -v" ? "original error\n" : "",
      edits: [],
    }),
  );
  assert.equal((await m.run("xyz123 --verbose")).stderr, "bash: xyz123: command not found\n");
  assert.equal((await m.run("./absent")).stderr, "bash: ./absent: No such file or directory\n");
  assert.equal((await m.run("custom -v")).stderr, "original error\n");
  assert.equal((await m.run("exit 127")).stderr, "");
  assert.equal((await m.run("xyz123 2>/dev/null")).stderr, "");
});

test("tr pipelines translate ranges locally and feed later stages and redirections", async (t) => {
  const m = setup(t).open(noModel);
  const upper = await m.run("echo hello | tr a-z A-Z");
  assert.equal(upper.exitCode, 0);
  assert.equal(upper.stderr, "");
  assert.equal(upper.stdout, "HELLO\n");
  await m.run("echo HELLO123 | tr '[:upper:]' '[:lower:]' | tr '0-9' '#' > out");
  assert.equal((await m.run("cat out")).stdout, "hello###\n");
  assert.equal((await m.run("printf 'héllo' | tr 'a-z' 'A-Z'")).stdout, "HéLLO");
});

test("rmdir and recursive rm update only the selected virtual subtree, including across sessions", async (t) => {
  const { open } = setup(t);
  const m = open(noModel);
  const reader = open(noModel);
  await m.run("mkdir shellie-terminal-test");
  const empty = await m.run("rmdir shellie-terminal-test");
  assert.equal(empty.exitCode, 0);
  assert.equal(empty.stdout + empty.stderr, "");
  assert.equal((await reader.run("ls -a")).stdout, ".\n..\n");
  await m.run("mkdir -p demo/sub && echo saved > demo/sub/file && touch demo/.hidden && touch demo2");
  for (const [cmd, reason] of [
    ["rmdir demo", /Directory not empty/],
    ["rmdir demo2", /Not a directory/],
    ["rm demo", /Is a directory/],
    ["rm -r demo/..", /Operation not permitted/],
    ["rm -rf /", /Operation not permitted/],
    ["rmdir missing", /No such file or directory/],
    ["rm -r missing", /No such file or directory/],
  ]) {
    const turn = await m.run(cmd);
    assert.equal(turn.exitCode, 1, cmd);
    assert.match(turn.stderr, reason);
  }
  assert.equal((await reader.run("cat demo/sub/file")).stdout, "saved\n");
  const result = await m.run("rm -r demo && ls -a");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, ".\n..\ndemo2\n");
  assert.equal((await reader.run("ls")).stdout, "demo2\n");
  assert.equal((await m.run("rm -rf missing")).exitCode, 0);
  const { files, modified } = reader.inspect();
  for (const path of ["demo", "demo/sub", "demo/sub/file", "demo/.hidden"]) {
    assert.equal(files[m.home + "/" + path], undefined);
    assert.equal(modified[m.home + "/" + path], undefined);
  }
});
