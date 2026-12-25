import { isUtf8 } from "node:buffer";
import { posix } from "node:path";
import ssh2 from "ssh2";
import { attributes, longname } from "./files.js";

const { STATUS_CODE: status, OPEN_MODE: flags } = ssh2.utils.sftp;
const maxBytes = 8192 * 3; // Maximum UTF-8 bytes for 8192 UTF-16 code units.
const within = (path, dir) => path === dir || path.startsWith(dir + "/");

function check(ok, message, code = status.FAILURE) {
  if (!ok) throw Object.assign(new Error(message), { sftpCode: code });
}

function exists(state, path) {
  check(Object.hasOwn(state.files, path), "No such file or directory", status.NO_SUCH_FILE);
  return state.files[path];
}

function parent(state, path) {
  check(exists(state, posix.dirname(path)) === null, "Not a directory");
}

function limit(n) {
  check(Number.isSafeInteger(n) && n >= 0 && n <= maxBytes, "Virtual file too large");
}

function resize(bytes, size) {
  limit(size);
  const next = Buffer.alloc(size);
  bytes.copy(next);
  return next;
}

function setAttributes(state, path, attrs) {
  if (attrs.mode !== undefined) (state.modes ??= {})[path] = attrs.mode & 0o777;
  if (attrs.mtime !== undefined) (state.modified ??= {})[path] = attrs.mtime * 1000;
}

function rename(state, from, to) {
  const source = exists(state, from);
  if (from === to) return;
  parent(state, to);
  check(!within(to, from) && !within(from, to), "Invalid directory move");
  const target = state.files[to];
  if (target !== undefined) {
    check((source === null) === (target === null), "Incompatible destination");
    check(!Object.keys(state.files).some((p) => p.startsWith(to + "/")), "Directory not empty");
  }
  // Move a whole subtree, including its metadata, in one SQLite commit.
  for (const path of Object.keys(state.files)) {
    if (!within(path, from)) continue;
    const dest = to + path.slice(from.length);
    check(dest.length <= 512, "Path too long");
    for (const map of [state.files, state.modified, state.modes]) {
      if (!map) continue;
      if (Object.hasOwn(map, path)) map[dest] = map[path];
      else delete map[dest];
      delete map[path];
    }
  }
  for (const session of Object.values(state.sessions)) {
    if (within(session.cwd, from)) session.cwd = to + session.cwd.slice(from.length);
  }
  const modified = (state.modified ??= {});
  modified[posix.dirname(to)] = modified[posix.dirname(from)] = Date.now();
}

export function serveSftp(machine, stream) {
  const handles = new Map();
  let next = 0;
  const { user } = machine.profile;
  const pathFor = (name, write = false) => {
    check(!/[\x00-\x1f\x7f]/.test(name), "Invalid filename");
    const path = posix.resolve(machine.home, name);
    check(path.length <= 512, "Path too long");
    if (write)
      check(
        path.startsWith(machine.home + "/") || path.startsWith("/tmp/"),
        "Write inside your virtual home or /tmp",
        status.PERMISSION_DENIED,
      );
    return path;
  };
  const ok = (id) => stream.status(id, status.OK);
  const eof = (id) => stream.status(id, status.EOF);
  const on = (name, fn) =>
    stream.on(name, (id, ...args) => {
      try {
        fn(id, ...args);
      } catch (error) {
        stream.status(id, error.sftpCode ?? status.FAILURE, error.message);
      }
    });
  stream.on("error", () => handles.clear());
  stream.on("close", () => handles.clear());
  stream.on("end", () => stream.end());

  function add(id, entry) {
    check(handles.size < 64, "Too many open handles");
    const handle = Buffer.alloc(4);
    handle.writeUInt32BE(++next);
    handles.set(next, entry);
    stream.handle(id, handle);
  }
  function get(handle, kind) {
    const entry = handle.length === 4 && handles.get(handle.readUInt32BE());
    check(entry && (!kind || entry.kind === kind), "Invalid handle");
    return entry;
  }
  function nameInfo(state, path, filename) {
    const attrs = attributes(state, path, user);
    return { filename, attrs, longname: longname(filename, attrs, user) };
  }

  on("REALPATH", (id, name) => {
    const path = pathFor(name);
    const state = machine.inspect();
    exists(state, path);
    stream.name(id, [nameInfo(state, path, path)]);
  });
  function stat(id, name) {
    const path = pathFor(name);
    const state = machine.inspect();
    // SSHFS looks up a newly created path between OPEN and the first WRITE.
    // Only this SFTP connection sees that provisional entry.
    if (state.files[path] === undefined) {
      for (const file of handles.values()) {
        if (file.path === path && file.kind === "file" && file.original === undefined && !file.failed) {
          return stream.attrs(id, { ...file.attrs, size: file.bytes.length });
        }
      }
    }
    exists(state, path);
    stream.attrs(id, attributes(state, path, user));
  }
  on("STAT", stat);
  on("LSTAT", stat);
  on("FSTAT", (id, handle) => {
    const entry = get(handle);
    stream.attrs(id, entry.kind === "file" ? { ...entry.attrs, size: entry.bytes.length } : entry.attrs);
  });
  on("OPENDIR", (id, name) => {
    const path = pathFor(name);
    const state = machine.inspect();
    check(exists(state, path) === null, "Not a directory");
    const items = Object.keys(state.files)
      .filter((p) => p !== path && posix.dirname(p) === path)
      .sort()
      .map((p) => nameInfo(state, p, posix.basename(p)));
    add(id, { kind: "dir", path, items, attrs: attributes(state, path, user) });
  });
  on("READDIR", (id, handle) => {
    const { items } = get(handle, "dir");
    if (!items.length) return eof(id);
    stream.name(id, items.splice(0, 8));
  });

  // Stage random-access writes as bytes. A client can split a Unicode code
  // point between packets. Publish only complete, valid text at CLOSE.
  function save(file, preview) {
    check(isUtf8(file.bytes) && !file.bytes.includes(0), "Only UTF-8 text files are supported");
    machine.saveFile(file.path, file.original, file.bytes.toString("utf8"), file.changes, preview);
  }
  function update(id, file, fn) {
    check(file.writable && !file.failed, "File is not writable", status.PERMISSION_DENIED);
    try {
      fn();
      file.dirty = true;
      if (isUtf8(file.bytes) && !file.bytes.includes(0)) save(file, true);
    } catch (error) {
      file.failed = true;
      throw error;
    }
    ok(id);
  }
  on("OPEN", (id, name, mode, attrs) => {
    const writable = Boolean(mode & flags.WRITE);
    const path = pathFor(name, writable);
    check(writable || mode & flags.READ, "Invalid open flags");
    check(writable || !(mode & (flags.CREAT | flags.TRUNC | flags.APPEND)), "Invalid read flags");
    const state = machine.inspect();
    const original = state.files[path];
    check(original !== null, "Is a directory");
    const create = original === undefined;
    if (create) {
      check(mode & flags.CREAT, "No such file", status.NO_SUCH_FILE);
      parent(state, path);
      state.files[path] = "";
    } else check(!(mode & flags.CREAT && mode & flags.EXCL), "File exists");
    const changes = {};
    if (create && attrs.mode !== undefined) changes.mode = attrs.mode & 0o777;
    setAttributes(state, path, changes);
    const dirty = create || Boolean(mode & flags.TRUNC);
    const file = {
      kind: "file",
      path,
      original,
      mode,
      writable,
      dirty,
      changes,
      attrs: attributes(state, path, user),
      bytes: Buffer.from(dirty ? "" : original),
    };
    if (dirty) save(file, true);
    add(id, file);
  });
  on("READ", (id, handle, offset, length) => {
    const file = get(handle, "file");
    check(file.mode & flags.READ, "File is not readable", status.PERMISSION_DENIED);
    if (offset >= file.bytes.length) return eof(id);
    limit(offset);
    stream.data(id, file.bytes.subarray(offset, offset + length));
  });
  on("WRITE", (id, handle, offset, data) => {
    const file = get(handle, "file");
    update(id, file, () => {
      check(!data.includes(0), "Only UTF-8 text files are supported");
      if (file.mode & flags.APPEND) offset = file.bytes.length;
      limit(offset);
      const end = offset + data.length;
      limit(end);
      if (end > file.bytes.length) file.bytes = resize(file.bytes, end);
      data.copy(file.bytes, offset);
    });
  });
  on("CLOSE", (id, handle) => {
    const entry = get(handle);
    handles.delete(handle.readUInt32BE());
    check(!entry.failed, "Upload was rejected");
    if (entry.dirty) save(entry, false);
    ok(id);
  });

  function setstat(id, name, attrs) {
    const path = pathFor(name, true);
    machine.editFiles((state, apply) => {
      const text = exists(state, path);
      if (attrs.size !== undefined) {
        check(text !== null, "Is a directory");
        const bytes = resize(Buffer.from(text), attrs.size);
        check(isUtf8(bytes) && !bytes.includes(0), "Invalid UTF-8 text size");
        apply([{ op: "write", target: path, value: bytes.toString("utf8") }]);
      }
      setAttributes(state, path, attrs);
    });
    ok(id);
  }
  on("SETSTAT", setstat);
  on("FSETSTAT", (id, handle, attrs) => {
    const file = get(handle);
    if (!file.writable) {
      check(attrs.size === undefined, "File is not writable", status.PERMISSION_DENIED);
      return setstat(id, file.path, attrs);
    }
    update(id, file, () => {
      if (attrs.size !== undefined) file.bytes = resize(file.bytes, attrs.size);
      if (attrs.mode !== undefined) {
        file.changes.mode = attrs.mode & 0o777;
        file.attrs.mode = 0o100000 | file.changes.mode;
      }
      if (attrs.mtime !== undefined) file.attrs.mtime = file.changes.mtime = attrs.mtime;
    });
  });
  on("MKDIR", (id, name, attrs) => {
    const path = pathFor(name, true);
    machine.editFiles((state, apply) => {
      check(state.files[path] === undefined, "File exists");
      parent(state, path);
      apply([{ op: "mkdir", target: path }]);
      setAttributes(state, path, attrs);
    });
    ok(id);
  });
  for (const op of ["REMOVE", "RMDIR"])
    on(op, (id, name) => {
      const path = pathFor(name, true);
      machine.editFiles((state, apply) => {
        check((exists(state, path) === null) === (op === "RMDIR"), "Wrong file type");
        check(!Object.keys(state.files).some((p) => p.startsWith(path + "/")), "Directory not empty");
        apply([{ op: "remove", target: path }]);
      });
      ok(id);
    });
  on("RENAME", (id, oldName, newName) => {
    const from = pathFor(oldName, true);
    const to = pathFor(newName, true);
    machine.editFiles((state) => rename(state, from, to));
    ok(id);
  });
}
