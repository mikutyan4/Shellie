import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
// The callback readline interface disables key editing when the *server*
// inherits TERM=dumb. The promises interface honors the client's PTY.
import { createInterface } from "node:readline/promises";
import { stripVTControlCharacters } from "node:util";
import { once, on } from "node:events";
import { PassThrough } from "node:stream";
import { Editor, leaveScreen } from "./editor.js";
import { complete } from "./grounding.js";
import { serveSftp } from "./sftp.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:net";
import ssh2 from "ssh2";

const banner =
  "Shellie simulation — virtual terminal. No real GPU or network. Do not enter secrets.\r\n";

function keyPair(path) {
  if (!existsSync(path)) {
    // Verify that the SSH library can load its output before persisting it.
    // Never replace an existing host or client identity on a parse error.
    for (let attempt = 0; attempt < 4; attempt++) {
      const { private: encoded } = ssh2.utils.generateKeyPairSync("ed25519");
      const key = ssh2.utils.parseKey(encoded);
      if (key instanceof Error) continue;
      writeFileSync(path, encoded, { flag: "wx", mode: 0o600 });
      return key;
    }
    throw new Error("Could not create a valid SSH key.");
  }
  const key = ssh2.utils.parseKey(readFileSync(path));
  if (key instanceof Error) throw key;
  return key;
}

function clean(text) {
  return stripVTControlCharacters(text).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
}

async function execute(machine, session, channel, command, tty, signal) {
  const output = (text) =>
    tty && text === "\x1b[H\x1b[2J" ? text : tty ? clean(text).replaceAll("\n", "\r\n") : clean(text);
  const errors = tty ? channel : channel.stderr;
  try {
    const { stdout, stderr, exitCode } = await machine.run(command, session, signal);
    if (stdout) channel.write(output(stdout));
    if (stderr) errors.write(output(stderr));
    return exitCode;
  } catch (error) {
    if (signal.aborted) return 130;
    errors.write(output("shellie: " + error.message + "\n"));
    return 125;
  }
}

async function shell(machine, channel, tty, command) {
  const session = machine.newSession();
  const controller = new AbortController();
  channel.on("error", () => controller.abort());
  channel.once("close", () => controller.abort());
  let status = 0;
  const editing = (line) => tty && /^\s*(?:vim|vi)(?:\s|$)/.test(line);
  if (command !== undefined && !editing(command)) {
    status = await execute(machine, session, channel, command, tty, controller.signal);
  } else if (!tty) {
    const lines = createInterface({ input: channel, crlfDelay: Infinity });
    for await (const line of lines) {
      if (/^(exit|logout)$/.test(line.trim())) break;
      if (line.trim()) status = await execute(machine, session, channel, line, tty, controller.signal);
    }
  } else {
    // Keep readline off the raw channel while in the editor. A single SSH
    // packet can contain the command, keystrokes and a following command.
    const input = new PassThrough();
    channel.columns = tty.cols || 80;
    const lines = createInterface({
      input,
      output: channel,
      terminal: true,
      crlfDelay: Infinity,
      completer: (prefix) => complete(prefix, machine.inspect(), session.cwd),
    });
    let editor, running, line;
    const prompt = () => {
      if (lines.closed) return;
      const { user, hostname } = machine.profile;
      const cwd = session.cwd === machine.home ? "~" : session.cwd;
      const text = user + "@" + hostname + ":" + clean(cwd) + "$ ";
      lines.setPrompt(text);
      channel.write(text);
    };
    const open = (name) => {
      try {
        editor = new Editor(machine, session, name, tty, (data) => channel.write(data));
      } catch (err) {
        channel.write("vim: " + clean(err.message) + "\r\n");
        session.lastExitCode = status = 1;
      }
    };
    tty.redraw = () => {
      channel.columns = tty.cols || 80;
      if (editor) editor.draw();
      else if (!running) channel.emit("resize");
    };
    lines.on("line", (value) => {
      line = value;
    });
    lines.on("SIGINT", () => {
      session.lastExitCode = status = 130;
      channel.write("^C");
      lines.clearLine();
      prompt();
    });
    if (command !== undefined) open(command);
    else prompt();
    channel.setEncoding("utf8");
    const interrupt = (data) => {
      if (running && data.includes("\x03")) running.abort();
    };
    let cr = false,
      interrupted = false;
    try {
      if (command === undefined || editor) {
        const packets = on(channel, "data", { close: ["end", "close"] });
        channel.on("data", interrupt);
        outer: for await (const [data] of packets) {
          const chunks = data.match(/[^\r\n]*[\r\n]|[^\r\n]+/g) ?? [];
          for (let i = 0; i < chunks.length; i++) {
            let chunk = chunks[i];
            // The data listener aborts the request immediately. This loop
            // still receives the same Ctrl+C and readline owns its prompt.
            if (interrupted) {
              const index = chunk.indexOf("\x03");
              if (index < 0) continue;
              chunk = chunk.slice(index);
              interrupted = false;
            }
            if (cr && chunk === "\n") {
              cr = false;
              continue;
            }
            cr = chunk.endsWith("\r");
            if (editor) {
              editor.input(chunk);
              if (editor.closed) {
                channel.write(leaveScreen);
                editor = undefined;
                session.lastExitCode = status = 0;
                if (command !== undefined) break outer;
                prompt();
              }
              continue;
            }
            // Readline treats a Tab embedded in a paste as whitespace.
            // Deliver it as a key and finish completion before a queued Enter.
            for (const piece of chunk.split(/(\t)/)) {
              if (!piece) continue;
              input.write(piece);
              if (piece === "\t" && lines.paused) await once(lines, "resume");
            }
            if (lines.closed) break outer;
            if (line === undefined) continue;
            const current = line;
            line = undefined;
            if (/^(exit|logout)$/.test(current.trim())) break outer;
            if (editing(current)) open(current);
            else if (current.trim()) {
              running = new AbortController();
              const signal = AbortSignal.any([controller.signal, running.signal]);
              const pending = execute(machine, session, channel, current, tty, signal);
              if (chunks[i + 1]?.includes("\x03")) running.abort();
              status = await pending;
              // A synchronous builtin may already have committed before
              // the next queued line was interrupted.
              interrupted = running.signal.aborted && status === 130;
              running = undefined;
            }
            if (!editor && !interrupted) prompt();
          }
        }
      }
    } finally {
      channel.off("data", interrupt);
      lines.close();
      input.destroy();
      if (editor && !channel.destroyed) channel.write(leaveScreen);
    }
  }
  if (!channel.destroyed) {
    channel.exit(status);
    channel.end();
  }
}

export async function serveSsh(machine, dataDir, port = 2222, password) {
  const dir = resolve(dataDir);
  const hostPath = join(dir, "host_key");
  const host = keyPair(hostPath);
  const clientPath = join(dir, "client_key");
  const key = keyPair(clientPath);
  const clients = new Set();
  const methods = password ? ["publickey", "password"] : ["publickey"];
  const server = new ssh2.Server({ hostKeys: [readFileSync(hostPath)], banner }, (client) => {
    client.setNoDelay(true);
    clients.add(client);
    client.once("close", () => clients.delete(client));
    client.on("error", () => client.end());
    let attempts = 0;
    client.on("authentication", (ctx) => {
      if (++attempts > 12) return client.end();
      if (ctx.username !== machine.profile.user) return ctx.reject(methods);
      if (ctx.method === "password" && password) {
        const input = Buffer.from(ctx.password);
        if (input.length === password.length && timingSafeEqual(input, password)) return ctx.accept();
        return ctx.reject(methods);
      }
      if (
        ctx.method !== "publickey" ||
        ctx.key.algo !== key.type ||
        !ctx.key.data.equals(key.getPublicSSH()) ||
        (ctx.signature && key.verify(ctx.blob, ctx.signature, ctx.hashAlgo) !== true)
      ) {
        return ctx.reject(methods);
      }
      ctx.accept();
    });
    client.on("ready", () =>
      client.on("session", (accept) => {
        const connection = accept();
        let tty;
        connection.on("pty", (accept, _reject, { rows, cols }) => {
          tty = { rows, cols };
          accept?.();
        });
        connection.on("window-change", (accept, _reject, { rows, cols }) => {
          if (tty) {
            Object.assign(tty, { rows, cols });
            tty.redraw?.();
          }
          accept?.();
        });
        const start = (accept, _reject, info) => {
          const channel = accept();
          shell(machine, channel, tty, info?.command).catch(() => channel.destroy());
        };
        connection.on("sftp", (accept) => serveSftp(machine, accept()));
        connection.on("shell", start);
        connection.on("exec", start);
      }),
    );
  });

  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  const bound = server.address().port;
  const known = join(dir, "known_hosts");
  const config = join(dir, "ssh_config");
  const address = bound === 22 ? "127.0.0.1" : `[127.0.0.1]:${bound}`;
  writeFileSync(known, `${address} ${host.type} ${host.getPublicSSH().toString("base64")}\n`, {
    mode: 0o600,
  });
  writeFileSync(
    config,
    `Host shellie
    HostName 127.0.0.1
    Port ${bound}
    User ${machine.profile.user}
    IdentityFile "${clientPath}"
    IdentitiesOnly yes
    IdentityAgent none
    UserKnownHostsFile "${known}"
    StrictHostKeyChecking yes
    BatchMode yes
`,
    { mode: 0o600 },
  );
  // A private LAN address is opt-in for this run. Keep the loopback
  // listener and its local key configuration available at the same time.
  let lan;
  const sockets = new Set();
  async function share(ip) {
    if (lan) {
      const closed = once(lan, "close");
      lan.close();
      for (const socket of sockets) socket.destroy();
      await closed;
      lan = undefined;
    }
    if (ip === "127.0.0.1") return;
    const listener = createServer((socket) => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      server.injectSocket(socket);
    });
    listener.listen(bound, ip);
    await once(listener, "listening");
    lan = listener;
  }
  async function stop() {
    await share("127.0.0.1");
    const closed = once(server, "close");
    server.close();
    for (const client of clients) client.end();
    return closed;
  }
  const fingerprint =
    "SHA256:" + createHash("sha256").update(host.getPublicSSH()).digest("base64").replace(/=+$/, "");
  return {
    server,
    config,
    stop,
    share,
    fingerprint,
    address: () => lan?.address()?.address ?? "127.0.0.1",
  };
}
