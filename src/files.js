// POSIX metadata for the guest only. Neither timestamps nor modes are read
// from the computer hosting Shellie.
export function attributes(state, path, user) {
  const directory = state.files[path] === null;
  const time = Math.floor(
    (state.modified?.[path] ?? state.created ?? (Date.parse(state.utc) || 0)) / 1000,
  );
  const uid =
    path === "/home/" + user || path.startsWith("/home/" + user + "/") || path.startsWith("/tmp/")
      ? 1000
      : 0;
  const permissions = state.modes?.[path] ?? (directory ? 0o755 : 0o644);
  return {
    uid,
    gid: uid,
    mode: (directory ? 0o040000 : 0o100000) | permissions,
    size: directory ? 4096 : Buffer.byteLength(state.files[path]),
    mtime: time,
    atime: time,
  };
}

export function longname(name, attrs, user, human = false) {
  const owner = attrs.uid === 0 ? "root" : user;
  const folder = (attrs.mode & 0o170000) === 0o040000;
  const mode = Array.from("rwxrwxrwx", (c, i) => (attrs.mode & (256 >> i) ? c : "-")).join("");
  const size = human && attrs.size >= 1024 ? (attrs.size / 1024).toFixed(1) + "K" : String(attrs.size);
  const time = new Date(attrs.mtime * 1000).toUTCString();
  return [
    (folder ? "d" : "-") + mode,
    folder ? "2" : "1",
    owner,
    owner,
    size.padStart(5),
    time.slice(8, 11),
    time.slice(5, 7),
    time.slice(17, 22),
    name,
  ].join(" ");
}
