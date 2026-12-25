import test from "node:test";
import assert from "node:assert/strict";
import { promisify } from "node:util";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Machine } from "../src/machine.js";
import { serveSsh } from "../src/ssh.js";

test("OpenSSH login, exec, status, key rejection and interactive PTY", { timeout: 15000 }, async (t) => {
  const dataDir = mkdtempSync(join(tmpdir(), "shellie-ssh-"));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const machine = new Machine({
    dataDir,
    agent: (input) => {
      const { cwd, command } = JSON.parse(input);
      const turn = { stdout: "", stderr: "", exitCode: 0, edits: [] };
      if (command === "pwd") turn.stdout = cwd + "\n";
      else if (command === "cd /tmp") turn.edits.push({ op: "cd", target: "/tmp", value: "" });
      else {
        turn.stderr = "failure\n";
        turn.exitCode = 46;
      }
      return JSON.stringify(turn);
    },
  });
  t.after(() => machine.close());
  const { server, config } = await serveSsh(machine, dataDir, 0);
  t.after(() => server.close());
  assert.equal(server.address().address, "127.0.0.1");
  assert.equal(statSync(join(dataDir, "client_key")).mode & 0o777, 0o600);
  const ssh = (...args) => promisify(execFile)("ssh", ["-F", config, ...args], { timeout: 4000 });
  await assert.rejects(ssh("-o", "PubkeyAuthentication=no", "shellie", "pwd"), { code: 255 });
  await assert.rejects(ssh("wrong@shellie", "pwd"), { code: 255 });
  assert.equal(machine.inspect().revision, 0);
  const { stdout, stderr } = await ssh("shellie", "pwd");
  assert.equal(stdout, "/home/researcher\n");
  assert.match(stderr, /Shellie simulation/);
  await assert.rejects(ssh("shellie", "bash -c 'exit 46'"), (error) => {
    assert.match(error.stderr, /failure/);
    return error.code === 46;
  });
  const session = spawn("ssh", ["-F", config, "-tt", "shellie"], { timeout: 5000 });
  let transcript = "";
  const commands = ["cd /tmp", "pwd", "exit"];
  session.stdout.on("data", (chunk) => {
    transcript += chunk;
    if (commands.length && transcript.endsWith("$ ")) session.stdin.write(commands.shift() + "\r");
  });
  const [status] = await once(session, "close");
  assert.equal(status, 0, transcript);
  assert.match(transcript, /\r\n\/tmp\r\n/);
  assert.equal((await ssh("shellie", "pwd")).stdout, "/home/researcher\n");
});

test(
  "interactive Vim saves virtual files, restores the prompt, and discards unsaved edits",
  { timeout: 15000 },
  async (t) => {
    const dataDir = mkdtempSync(join(tmpdir(), "shellie-vim-"));
    const machine = new Machine({ dataDir, agent: () => assert.fail("unexpected inference") });
    const { stop, config } = await serveSsh(machine, dataDir, 0);
    t.after(async () => {
      await stop();
      machine.close();
      rmSync(dataDir, { recursive: true, force: true });
    });
    async function send(input, ...args) {
      const ssh = spawn("ssh", ["-F", config, "-tt", "shellie", ...args], { timeout: 5000 });
      let out = "",
        err = "";
      ssh.stdout.on("data", (s) => (out += s));
      ssh.stderr.on("data", (s) => (err += s));
      ssh.stdin.end(input);
      const [code] = await once(ssh, "close");
      assert.equal(code, 0, err + out.slice(-600));
      return out;
    }
    const out = await send(
      "hello\rls\rmkdir runs\rcd runs\rvim note.txt\riabc\rsecond\x1b:w\rA!\x1b:wq\rcat note.txt\rexit\r",
    );
    assert.match(out, /hello: command not found\r\nresearcher@atlas/);
    assert.match(out, /\x1b\[\?1049h/);
    assert.match(out, /written/);
    assert.match(out, /\x1b\[\?1049l/);
    assert.match(out, /abc\r\nsecond!\r\n/);
    const reopened = await send("dd:q\r:q!\r", "vi runs/note.txt");
    assert.match(reopened, /E37:/);
    const { stdout } = await promisify(execFile)("ssh", ["-F", config, "shellie", "cat runs/note.txt"]);
    assert.equal(stdout, "abc\nsecond!\n");
    await send("Aé\x1b:wq\r", "vim runs/note.txt");
    assert.equal((await machine.run("cat runs/note.txt", "mcp")).stdout, "abcé\nsecond!\n");
  },
);

test(
  "SSH PTY supports both Backspace keys, line editing and visible command errors under TERM=dumb",
  { timeout: 12000 },
  async (t) => {
    const dataDir = mkdtempSync(join(tmpdir(), "shellie-erase-"));
    const machine = new Machine({ dataDir, agent: () => assert.fail("unexpected inference") });
    const { config, stop } = await serveSsh(machine, dataDir, 0);
    t.after(async () => {
      await stop();
      machine.close();
      rmSync(dataDir, { recursive: true, force: true });
    });
    const previous = process.env.TERM;
    process.env.TERM = "dumb";
    t.after(() => {
      if (previous === undefined) delete process.env.TERM;
      else process.env.TERM = previous;
    });
    const client = spawn("ssh", ["-F", config, "-tt", "shellie"], { timeout: 6000 });
    let transcript = "";
    client.stdout.on("data", (chunk) => (transcript += chunk));
    client.stdin.end(
      "cd /home\rasdfadf\recho $?\r\x7fpwx\x7fd\rpwq\bd\recho abc\x7f\bde\recho first second\x17third\recho ABC\x1b[D\x7f\rpwz\x7f\x7f\x7f\recho 😁\x7fok\rexit\r",
    );
    const [code] = await once(client, "close");
    assert.equal(code, 0, transcript);
    assert.match(
      transcript,
      /asdfadf\r\nbash: asdfadf: command not found\r\nresearcher@atlas:\/home\$ echo \$\?\r\n127\r\n/,
    );
    assert.equal(transcript.match(/\r\n\/home\r\n/g)?.length, 2, transcript);
    for (const line of ["ade", "first third", "AC", "ok"])
      assert.ok(transcript.includes("\r\n" + line + "\r\n"), transcript);
    await assert.rejects(promisify(execFile)("ssh", ["-F", config, "shellie", "asdfadf"]), (e) => {
      assert.equal(e.stdout, "");
      assert.match(e.stderr, /bash: asdfadf: command not found\n$/);
      return e.code === 127;
    });
  },
);

async function guestTerminal(t, agent) {
  const dataDir = mkdtempSync(join(tmpdir(), "shellie-terminal-"));
  const machine = new Machine({ dataDir, agent });
  const { config, stop } = await serveSsh(machine, dataDir, 0);
  const client = spawn("ssh", ["-F", config, "-tt", "shellie"], { timeout: 6000 });
  const closed = once(client, "close");
  let transcript = "";
  client.stdout.on("data", (chunk) => (transcript += chunk));
  t.after(async () => {
    if (client.exitCode === null) client.kill();
    await stop();
    machine.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  return {
    machine,
    write: (data) => client.stdin.write(data),
    async end(data) {
      client.stdin.end(data);
      const [code] = await closed;
      assert.equal(code, 0, transcript);
      return transcript;
    },
  };
}

test(
  "OpenSSH completes virtual paths, preserves history and runs the reported commands without inference",
  { timeout: 10000 },
  async (t) => {
    const term = await guestTerminal(t, () => assert.fail("unexpected model call"));
    const out = await term.end(
      [
        "mkdir shellie-terminal-test",
        "touch shellie-note",
        "cd shellie-\t",
        "pwd",
        "echo test123 > sample.txt",
        "cat sam\t",
        "echo hello | tr a-z A-Z",
        "\x1b[A",
        "\x1b[A\x1b[Bpwd",
        "cd ..",
        "rmdir shellie-terminal-test",
        "rm -r shellie-terminal-test",
        "mkdir empty",
        "rmdir empty",
        "ls -a",
        "exit",
        "",
      ].join("\r"),
    );
    assert.match(out, /cd shellie-terminal-test\/\r\n/);
    assert.match(out, /cat sample\.txt\r\ntest123\r\n/);
    assert.equal(out.match(/\r\nHELLO\r\n/g)?.length, 2, out);
    assert.equal(out.match(/\r\n\/home\/researcher\/shellie-terminal-test\r\n/g)?.length, 2, out);
    assert.match(out, /Directory not empty/);
    assert.match(out, /ls -a\r\n\.\r\n\.\.\r\nshellie-note\r\nresearcher/);
    assert.doesNotMatch(out, /shellie:|unexpected model call/);
  },
);

test(
  "Ctrl+C cancels an in-flight command, clears partial input, sets 130 and prints one prompt",
  { timeout: 10000 },
  async (t) => {
    const started = Promise.withResolvers();
    const term = await guestTerminal(t, (input, signal) => {
      assert.equal(JSON.parse(input).command, "sleep 90");
      started.resolve();
      return new Promise((_, reject) =>
        signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    });
    term.write("sleep 90\r");
    await started.promise;
    const out = await term.end("\x03echo $?\rpartial\x03echo $?\rwhoami\rexit\r");
    assert.equal(out.match(/\^C\r\nresearcher@atlas:~\$ echo \$\?\r\n130\r\n/g)?.length, 2, out);
    assert.equal(out.match(/researcher@atlas:~\$ /g)?.length, 6, out);
    assert.match(out, /whoami\r\nresearcher\r\n/);
  },
);

test(
  "Tab uses the live guest directory and handles ambiguity, hidden entries and spaces",
  { timeout: 10000 },
  async (t) => {
    const term = await guestTerminal(t, () => assert.fail("unexpected model call"));
    const m = term.machine;
    await m.run(
      "mkdir -p parent/testing && mkdir -p parent/testbed && mkdir parent/.hidden && mkdir 'two words'",
    );
    const out = await term.end(
      [
        "cd parent",
        "cd tes\ting",
        "pwd",
        "cd ..",
        "cd .hi\t",
        "pwd",
        "cd",
        "cd tw\t",
        "pwd",
        "cd",
        "cd not-a-match\t",
        "whoam\t",
        "exit",
        "",
      ].join("\r"),
    );
    for (const name of ["parent/testing", "parent/.hidden", "two words"]) {
      assert.ok(out.includes("\r\n" + m.home + "/" + name + "\r\n"), out);
    }
    assert.match(out, /cd not-a-match\r\nbash: cd: not-a-match: No such file or directory/);
    assert.match(out, /whoami\r\nresearcher\r\n/);
  },
);

test(
  "a queued Ctrl+C cancels even when Enter and the interrupt arrive together",
  { timeout: 10000 },
  async (t) => {
    const term = await guestTerminal(
      t,
      (_, signal) =>
        new Promise((_, reject) => {
          signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        }),
    );
    const out = await term.end("sleep 90\r\x03echo $?\rexit\r");
    assert.match(out, /sleep 90\r\n\^C\r\nresearcher@atlas:~\$ echo \$\?\r\n130\r\n/);
  },
);
