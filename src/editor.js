import { posix } from "node:path";

// A small modal editor for SSH PTYs. Never spawn a host editor or interpret
// shell escapes, modelines, plugins or control sequences from virtual files.
const printable = (text) => text.replace(/\t/g, "    ").replace(/[\x00-\x1f\x7f-\x9f]/g, "?");
const enterScreen = "\x1b[?1049h\x1b[2J";
export const leaveScreen = "\x1b[?25h\x1b[?1049l";
const at = (row, col = 1) => "\x1b[" + row + ";" + col + "H";

export class Editor {
  constructor(machine, session, command, tty, write) {
    this.machine = machine;
    this.cwd = session.cwd;
    this.tty = tty;
    this.write = write;
    this.name = command.trim().replace(/^(vi|vim)\b\s*/, "");
    if (this.name) {
      this.path = this.resolve(this.name);
      this.original = machine.inspect().files[this.path];
      if (this.original === null) throw new Error("Is a directory");
    }
    this.lines = (this.original ?? "")
      .replace(/\n$/, "")
      .split("\n")
      .map((s) => Array.from(s));
    this.row = this.col = this.top = 0;
    this.mode = "NORMAL";
    this.pending = this.message = this.command = "";
    this.history = [];
    this.dirty = false;
    this.closed = false;
    write(enterScreen);
    this.draw();
  }

  resolve(name) {
    if (!/^(?:~\/)?[\w./][\w./-]*$/.test(name)) throw new Error("Use a single filename without spaces");
    const path = posix.resolve(this.cwd, name.replace(/^~\//, this.machine.home + "/"));
    if (path.length > 512) throw new Error("Virtual path too long");
    return path;
  }

  get line() {
    return this.lines[this.row];
  }

  full() {
    if (this.lines.length + this.lines.reduce((n, l) => n + l.length, 0) < 8192) return false;
    this.message = "Virtual file limit reached";
    return true;
  }

  draw() {
    const height = Math.max(1, Math.min(this.tty.rows || 24, 120) - 2);
    const width = Math.max(1, Math.min(this.tty.cols || 80, 320) - 1);
    this.top = Math.max(0, Math.min(this.row, Math.max(this.top, this.row - height + 1)));
    const x = Array.from(printable(this.line.slice(0, this.col).join(""))).length;
    const scroll = Math.max(0, x - width + 1);
    const clip = (s, left = 0) =>
      Array.from(printable(s))
        .slice(left, left + width)
        .join("");
    let out = "\x1b[?25l";
    for (let i = 0; i < height; i++) {
      const line = this.lines[this.top + i];
      out += at(i + 1) + "\x1b[K" + (line ? clip(line.join(""), scroll) : "\x1b[34m~\x1b[0m");
    }
    const title =
      (this.name || "[No Name]") +
      (this.dirty ? " [+]" : "") +
      "   " +
      (this.row + 1) +
      "," +
      (this.col + 1) +
      "   " +
      this.lines.length +
      "L";
    const cmd = this.mode === "COMMAND";
    const footer = cmd
      ? ":" + this.command
      : this.message ||
        (this.mode === "INSERT" ? "-- INSERT --" : "NORMAL   i insert   :w save   :q quit");
    out += at(height + 1) + "\x1b[7m" + clip(title).padEnd(width) + "\x1b[0m";
    out += at(height + 2) + "\x1b[K" + clip(footer);
    out += cmd
      ? at(height + 2, Math.min(width, footer.length + 1))
      : at(this.row - this.top + 1, x - scroll + 1);
    this.write(out + "\x1b[?25h");
  }

  remember() {
    this.history.push({
      lines: this.lines.map((l) => l.slice()),
      row: this.row,
      col: this.col,
      dirty: this.dirty,
    });
    if (this.history.length > 32) this.history.shift();
  }

  ex(command) {
    this.mode = "NORMAL";
    this.command = "";
    if (command === "q!" || (command === "q" && !this.dirty)) this.closed = true;
    else if (command === "q") this.message = "E37: No write since last change (add ! to override)";
    else if (command) {
      const save = /^(w|wq|x)(?: +(.+))?$/.exec(command);
      if (!save) {
        this.message = "Supported commands: :w [file]  :wq  :x  :q  :q!";
        return;
      }
      if (save[1] === "x" && !this.dirty && !save[2]) {
        this.closed = true;
        return;
      }
      try {
        const name = save[2] || this.name;
        if (!name) throw new Error("No file name");
        const path = this.resolve(name);
        const text = this.lines.map((l) => l.join("")).join("\n");
        const value = text || this.dirty ? text + "\n" : (this.original ?? "");
        this.machine.saveFile(path, path === this.path ? this.original : undefined, value);
        this.original = value;
        this.path = path;
        this.name = name;
        this.dirty = false;
        this.history = [];
        this.message = '"' + name + '" ' + Buffer.byteLength(value) + "B written";
        this.closed = save[1] !== "w";
      } catch (error) {
        this.message = "E212: " + error.message;
      }
    }
  }

  insert(key) {
    if (key === "\x7f" || key === "\b") {
      if (this.col) this.line.splice(--this.col, 1);
      else if (this.row) {
        const [line] = this.lines.splice(this.row--, 1);
        this.col = this.line.length;
        this.line.push(...line);
      } else return;
    } else if (key === "\r" || key === "\n") {
      this.lines.splice(this.row + 1, 0, this.line.splice(this.col));
      this.row++;
      this.col = 0;
    } else if (key === "\t" || key >= " ") this.line.splice(this.col++, 0, key);
    else return;
    this.dirty = true;
  }

  normal(key) {
    const action = this.pending + key;
    this.pending = "";
    if (["d", "g", "Z"].includes(action)) this.pending = key;
    else if (action === ":") this.mode = "COMMAND";
    else if (action === "ZZ") this.ex("x");
    else if (action === "u" && this.history.length) Object.assign(this, this.history.pop());
    else if (action === "h") this.col--;
    else if (action === "l") this.col++;
    else if (action === "j") this.row++;
    else if (action === "k") this.row--;
    else if (action === "0") this.col = 0;
    else if (action === "$") this.col = this.line.length;
    else if (action === "gg") this.row = this.col = 0;
    else if (action === "G") this.row = this.lines.length - 1;
    else if (["i", "I", "a", "A", "o", "O", "x", "dd"].includes(action)) {
      if ((key === "o" || key === "O") && this.full()) return;
      this.remember();
      if (action === "dd") {
        this.lines.splice(this.row, 1);
        if (!this.lines.length) this.lines.push([]);
        this.dirty = true;
      } else if (action === "x") {
        if (this.line.splice(this.col, 1).length) this.dirty = true;
      } else {
        this.mode = "INSERT";
        if (key === "a") this.col++;
        if (key === "A") this.col = this.line.length;
        if (key === "I") this.col = 0;
        if (key === "o" || key === "O") {
          if (key === "o") this.row++;
          this.lines.splice(this.row, 0, []);
          this.col = 0;
          this.dirty = true;
        }
      }
    }
  }

  input(text) {
    for (const key of text.match(/\x1b(?:\[|O)[ABCD]|./gsu) ?? []) {
      this.message = "";
      if (key === "\x1b" || key === "\x03") {
        if (this.mode === "INSERT") this.col--;
        this.mode = "NORMAL";
        this.pending = this.command = "";
      } else if (this.mode === "COMMAND") {
        if (key === "\r" || key === "\n") this.ex(this.command.trim());
        else if (key === "\x7f" || key === "\b") this.command = this.command.slice(0, -1);
        else if (key >= " " && this.command.length < 512) this.command += key;
      } else if (key.startsWith("\x1b")) this.normal({ A: "k", B: "j", C: "l", D: "h" }[key.at(-1)]);
      else if (this.mode === "INSERT") {
        if (key === "\x7f" || key === "\b" || !this.full()) this.insert(key);
      } else this.normal(key);
      if (this.closed) return;
      this.row = Math.max(0, Math.min(this.row, this.lines.length - 1));
      this.col = Math.max(0, Math.min(this.col, this.line.length - (this.mode === "INSERT" ? 0 : 1)));
    }
    this.draw();
  }
}
