import { mkdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { builtin, devices, scriptRedirect } from "./grounding.js";
import { training } from "./training.js";
import { generate } from "./agent.js";

const label = z.string().trim().min(1).max(128);
const count = z.int().positive();
const profileSchema = z.strictObject({
  hostname: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9.-]{0,62}$/),
  user: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/),
  os: label,
  kernel: label,
  architecture: label,
  cpu: label,
  logicalCpus: count,
  ramGiB: count,
  diskGiB: count,
  gpu: z.strictObject({
    count: z.int().min(0).max(128),
    name: label,
    memoryMiB: count,
    driver: label,
    cuda: label,
    capability: label.optional(),
    family: label.optional(),
  }),
  software: z.record(label, label),
});

export const commandSchema = z.string().min(1).max(4096);
export const sessionSchema = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,47}$/);
export const defaultProfile = new URL("../profiles/h100.json", import.meta.url);

function initialState(home) {
  return {
    files: Object.fromEntries(
      ["/", "/home", home, "/tmp", "/opt", "/etc", "/var", "/usr"].map((p) => [p, null]),
    ),
    facts: {},
    created: Date.now(),
    modified: {},
    sessions: {},
  };
}

// Only virtual POSIX names enter this map. No model-supplied path goes to a host I/O API.
function applyEdits(state, session, home, edits) {
  const { files, facts } = state;
  state.created ??= Date.now();
  const modified = (state.modified ??= {});
  function directory(path) {
    if (files[path] === null) return;
    if (Object.hasOwn(files, path)) throw new Error("Expected a virtual directory");
    directory(posix.dirname(path));
    files[path] = null;
    modified[path] = Date.now();
    modified[posix.dirname(path)] = Date.now();
  }

  for (const { op, target, value } of edits) {
    if (/[\x00-\x1f\x7f]/.test(target) || target in Object.prototype)
      throw new Error("Invalid edit target");
    if (op === "set" || op === "unset") {
      if (!/^[A-Za-z_][A-Za-z_0-9]*$/.test(target)) throw new Error("Invalid variable name");
      if (op === "set") session.env[target] = value;
      else delete session.env[target];
      continue;
    }
    if (op === "remember" || op === "forget") {
      if (op === "remember") facts[target] = value;
      else delete facts[target];
      continue;
    }
    const path = posix.resolve(session.cwd, target.replace(/^~(?=\/|$)/, home));
    if (path.length > 512) throw new Error("Virtual path too long");
    switch (op) {
      case "mkdir":
        directory(path);
        break;
      case "write":
        if (value.length > 8192) throw new Error("Virtual file limit reached (8192 characters)");
        if (files[path] === null) throw new Error("Cannot overwrite a directory with a file");
        directory(posix.dirname(path));
        if (files[path] === undefined) modified[posix.dirname(path)] = Date.now();
        files[path] = value;
        modified[path] = Date.now();
        break;
      case "remove":
        if (path === "/" || path === "/home" || path === home)
          throw new Error("Protected virtual directory");
        if (Object.hasOwn(files, path)) modified[posix.dirname(path)] = Date.now();
        for (const name of Object.keys(files)) {
          if (name === path || name.startsWith(path + "/")) {
            delete files[name];
            delete modified[name];
            if (state.modes) delete state.modes[name];
          }
        }
        break;
      case "cd":
        directory(path); // System directories are implicit until first visited.
        session.cwd = path;
        break;
    }
  }
}

export class Machine {
  constructor({ dataDir, profilePath = defaultProfile, agent }) {
    this.profile = profileSchema.parse(JSON.parse(readFileSync(profilePath, "utf8")));
    this.home = "/home/" + this.profile.user;
    this.agent = agent;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dataDir, "machine.sqlite"));
    this.db.exec(`
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS machine (
        id INTEGER PRIMARY KEY CHECK(id=1), profile TEXT NOT NULL,
        revision INTEGER NOT NULL, state TEXT NOT NULL
      );
    `);
    const profile = JSON.stringify(this.profile);
    this.db
      .prepare("INSERT OR IGNORE INTO machine VALUES (1, ?, 0, ?)")
      .run(profile, JSON.stringify(initialState(this.home)));
    if (this.db.prepare("SELECT profile FROM machine").get().profile !== profile) {
      this.close();
      throw new Error("Profile differs from saved machine. Choose another SHELLIE_DATA directory.");
    }
  }

  close() {
    this.db.close();
  }

  inspect() {
    const { revision, state } = this.db.prepare("SELECT revision, state FROM machine").get();
    return { revision, profile: this.profile, ...JSON.parse(state) };
  }

  newSession() {
    return { cwd: this.home, env: {}, lastExitCode: 0 };
  }

  // SFTP mutations use the same revision check and quota as terminal turns.
  // Preview lets a client learn about a rejected write before it closes.
  editFiles(change, preview = false) {
    const { revision, profile, ...state } = this.inspect();
    change(state, (edits) => applyEdits(state, this.newSession(), this.home, edits));
    this.#commit(state, revision, preview);
  }

  // An editor or upload may span commits to unrelated files.
  saveFile(path, original, value, attrs = {}, preview = false) {
    this.editFiles((state, apply) => {
      if (state.files[path] !== original) throw new Error("File changed in another session");
      if (state.files[posix.dirname(path)] !== null) throw new Error("No such directory");
      apply([{ op: "write", target: path, value }]);
      if (attrs.mode !== undefined) (state.modes ??= {})[path] = attrs.mode & 0o777;
      if (attrs.mtime !== undefined) state.modified[path] = attrs.mtime * 1000;
    }, preview);
  }

  // Named MCP/CLI sessions resume. SSH callers pass a fresh per-channel object.
  async run(command, session = "default", signal) {
    commandSchema.parse(command);
    signal?.throwIfAborted();
    const { revision, profile, ...state } = this.inspect();
    const durable = typeof session === "string";
    if (durable) sessionSchema.parse(session);
    const current = durable
      ? Object.hasOwn(state.sessions, session)
        ? state.sessions[session]
        : this.newSession()
      : structuredClone(session);
    if (state.files[current.cwd] !== null) current.cwd = this.home;
    const snapshot = {
      profile,
      files: state.files,
      facts: state.facts,
      ...current,
      gpus: /nvidia-smi|gpu|cuda/i.test(command) ? devices(profile) : undefined,
      utc: new Date().toISOString(),
      command,
    };
    let turn = builtin({
      ...snapshot,
      created: state.created,
      modified: state.modified,
      modes: state.modes,
    });
    if (!turn) {
      const timeout = AbortSignal.timeout(240000);
      const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const redirect = scriptRedirect(snapshot);
      const input = redirect ? { ...snapshot, command: redirect.command } : snapshot;
      turn = await (training(input, this.agent, deadline) ?? generate(this.agent, input, deadline));
      if (redirect) {
        turn.edits.push({ op: "write", target: redirect.target, value: redirect.prefix + turn.stdout });
        turn.stdout = "";
      }
    }
    signal?.throwIfAborted();
    applyEdits(state, current, this.home, turn.edits);
    current.lastExitCode = turn.exitCode;
    if (durable) state.sessions[session] = current;
    this.#commit(state, revision);
    if (!durable) Object.assign(session, current);
    return {
      simulated: true,
      stdout: turn.stdout,
      stderr: turn.stderr,
      exitCode: turn.exitCode,
      cwd: current.cwd,
      revision: revision + 1,
    };
  }

  #commit(state, revision, preview = false) {
    const next = JSON.stringify(state);
    if (Buffer.byteLength(next) > 16384) throw new Error("Demo state limit reached (16 KiB)");
    if (preview) return;

    // A different server may have updated this machine during inference.
    // Publish output only if the entire proposed transition committed.
    const committed = this.db
      .prepare("UPDATE machine SET revision=revision+1, state=? WHERE revision=?")
      .run(next, revision);
    if (!committed.changes) throw new Error("Machine changed during generation. Retry the command.");
  }
}
