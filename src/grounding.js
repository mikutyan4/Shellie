import { attributes, longname } from "./files.js";
import { hardware, idleGpuTable } from "./hardware.js";
import { posix } from "node:path";

// Only check unambiguous read-only probes. The model handles arbitrary shell
// syntax, changing measurements and programs that aren't covered here.
export function devices(profile) {
  const { gpu } = profile;
  return Array.from({ length: gpu.count }, (_, index) => ({
    index,
    name: gpu.name,
    "memory.total": gpu.memoryMiB,
    driver_version: gpu.driver,
    ...(gpu.capability ? { compute_cap: gpu.capability } : {}),
    uuid: `GPU-00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  }));
}

function gpuRows(command, gpus) {
  if (command === "nvidia-smi -L") {
    return gpus.map((d) => `GPU ${d.index}: ${d.name} (UUID: ${d.uuid})\n`).join("");
  }
  const match = /^nvidia-smi +--query-gpu=([\w.,]+) +--format=csv((?:,(?:noheader|nounits))*)$/.exec(
    command,
  );
  if (!match || !gpus.length) return;
  const fields = match[1].split(",");
  if (!fields.every((f) => Object.hasOwn(gpus[0], f))) return;
  const options = match[2].split(",");
  const unit = options.includes("nounits") ? "" : " MiB";
  const lines = gpus.map((gpu) =>
    fields.map((f) => gpu[f] + (f === "memory.total" ? unit : "")).join(", "),
  );
  if (!options.includes("noheader")) {
    lines.unshift(fields.map((f) => (f === "memory.total" ? "memory.total [MiB]" : f)).join(", "));
  }
  return lines.join("\n") + "\n";
}

function probe(command, state) {
  const { profile, cwd, gpus } = state;
  if (command === "pwd") return cwd + "\n";
  const info = hardware(command, profile);
  if (info !== undefined) return info;
  if (command === "whoami") return profile.user + "\n";
  if (command === "nvidia-smi" && !Object.keys(state.facts).length) return idleGpuTable(state);
  if (command.startsWith("nvidia-smi ")) return gpuRows(command, gpus);
}

// Expand only simple ASCII ranges and the two case classes. Avoid handing
// arbitrary input to a regular expression or running the host's tr.
function characterSet(word) {
  if (word === "[:lower:]") word = "a-z";
  if (word === "[:upper:]") word = "A-Z";
  if (!word || /[^\x20-\x7e]|[\\[\]]/.test(word)) return;
  let chars = "";
  for (let i = 0; i < word.length; i++) {
    if (word[i + 1] === "-" && i + 2 < word.length) {
      const end = word.charCodeAt(i + 2);
      if (word.charCodeAt(i) > end) return;
      for (let code = word.charCodeAt(i); code <= end; code++) chars += String.fromCharCode(code);
      i += 2;
    } else chars += word[i];
  }
  return chars;
}

function translate(text, args) {
  const words = literalWords(args.replace(/(^| )\[:(lower|upper):\](?= |$)/g, "$1'[:$2:]'"));
  if (words?.length !== 2 || words[0].startsWith("-")) return;
  const [from, to] = words.map(characterSet);
  if (!from || !to) return;
  const table = new Map();
  for (let i = 0; i < from.length; i++) table.set(from[i], to[i] ?? to.at(-1));
  return Array.from(text, (ch) => table.get(ch) ?? ch).join("");
}

function filter(text, command, filename = "") {
  if (command.startsWith("tr ")) return translate(text, command.slice(3).trim());
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  if (command === "cat") return text;
  if (command === "cat -n") {
    return lines.map((line, i) => String(i + 1).padStart(6) + "\t" + line).join("");
  }
  const wc = /^wc(?: +-([lwcm]+))?$/.exec(command);
  if (wc) {
    const flags = wc[1] ?? "lwc";
    const counts = {
      l: text.match(/\n/g)?.length ?? 0,
      w: text.match(/\S+/g)?.length ?? 0,
      m: Array.from(text).length,
      c: Buffer.byteLength(text),
    };
    const fields = Object.keys(counts)
      .filter((key) => flags.includes(key))
      .map((key) => counts[key]);
    return fields.join(" ") + (filename ? " " + filename : "") + "\n";
  }
  const match = /^(head|tail)(?: +-(?:n *)?(\d+))?$/.exec(command);
  if (match) {
    const count = Number(match[2] ?? 10);
    if (!count) return "";
    return (match[1] === "head" ? lines.slice(0, count) : lines.slice(-count)).join("");
  }
}

// Only literal text is predictable without a shell. Defer substitutions,
// escapes, globbing, quoted operators and unsupported commands to the agent.
function literalWords(rest, home) {
  const words = [];
  while (rest) {
    const token = /^(?:'([^']*)'|"([^"$\x60\\]*)"|((?:~\/)?[a-zA-Z0-9_./:%+=,-]+))(?: +|$)/.exec(rest);
    if (!token) return;
    if (!home && token[3]?.startsWith("~/")) return;
    words.push(token[1] ?? token[2] ?? token[3].replace(/^~\//, home + "/"));
    rest = rest.slice(token[0].length);
  }
  return words;
}

function literalOutput(command) {
  const match = /^(echo|printf)(?: +(.*))?$/.exec(command);
  if (!match) return;
  const words = literalWords(match[2] ?? "");
  if (!words) return;
  if (match[1] === "echo") {
    const end = words[0] === "-n" ? (words.shift(), "") : "\n";
    if (/^-[neE]+$/.test(words[0])) return;
    return words.join(" ") + end;
  }
  const fmt = words.shift();
  if (!fmt || /\\(?![nt])|%(?!s)/.test(fmt)) return;
  const format = fmt.replaceAll("\\n", "\n").replaceAll("\\t", "\t");
  if (!fmt.includes("%s")) return format;
  // Avoid unbounded expansion of guest strings.
  let output = "";
  do {
    output += format.replaceAll("%s", () => words.shift() ?? "");
    if (output.length > 8192) return;
  } while (words.length);
  return output;
}

// Split only unquoted shell operators. Defer compound syntax that we cannot
// interpret, including substitutions and escaped separators, as a single turn.
function split(command) {
  const parts = [];
  let start = 0,
    quote = "";
  for (let i = 0; i < command.length; i++) {
    const c = command[i];
    if (quote) {
      if (c === quote) quote = "";
      else if (quote === '"' && c === "\\") i++;
    } else if (c === "'" || c === '"') {
      quote = c;
    } else if (c === "\\" || c === "<" || c === "\x60") {
      return;
    } else if (";&|\n>".includes(c)) {
      const op = ["&&", ">>"].includes(command.slice(i, i + 2)) ? command.slice(i, i + 2) : c;
      if (op === "&" || (c === ">" && /\d/.test(command[i - 1]))) return;
      const text = command.slice(start, i).trim();
      if (!text) return;
      parts.push({ text, op });
      i += op.length - 1;
      start = i + 1;
    }
  }
  if (quote) return;
  const text = command.slice(start).trim();
  if (text) parts.push({ text, op: "" });
  else if (parts.at(-1)?.op !== ";") return;
  return parts;
}

function listing(state, path, name, flags) {
  const { files, profile } = state;
  const dir = files[path] === null && !flags.includes("d");
  let entries = [name];
  if (dir) {
    entries = Object.keys(files)
      .filter((p) => p !== path && posix.dirname(p) === path)
      .map((p) => posix.basename(p))
      .filter((n) => /[aA]/.test(flags) || !n.startsWith("."))
      .sort();
    if (flags.includes("a")) entries.unshift(".", "..");
  }
  if (!flags.includes("l")) return entries.map((n) => n + "\n").join("");
  let blocks = 0;
  const lines = entries.map((n) => {
    const item = dir ? posix.resolve(path, n) : path;
    const attrs = attributes(state, item, profile.user);
    blocks += Math.ceil(attrs.size / 4096) * 4;
    return longname(n, attrs, profile.user, flags.includes("h")) + "\n";
  });
  return (dir ? "total " + blocks + "\n" : "") + lines.join("");
}

const error = (stderr, exitCode = 1) => ({ stdout: "", stderr: stderr + "\n", exitCode });
const pathWord = /^(?:~(?:\/|$))?[a-zA-Z0-9_./-]*$/;
const virtual = (name, state) => posix.resolve(state.cwd, name.replace(/^~(?=\/|$)/, state.home));

function removeEntries(command, state, edits) {
  const words = literalWords(command, state.home);
  if (!words) return;
  const [op, ...args] = words;
  const dirsOnly = op === "rmdir";
  let recursive = false,
    force = false;
  while (args[0]?.startsWith("-") && args[0] !== "-") {
    const flag = args.shift();
    if (flag === "--") break;
    if (dirsOnly) return;
    if (flag === "--recursive") recursive = true;
    else if (flag === "--force") force = true;
    else if (/^-[rRf]+$/.test(flag)) {
      recursive ||= /[rR]/.test(flag);
      force ||= flag.includes("f");
    } else return;
  }
  if (!args.length)
    return force ? "" : error(op + ": missing operand\nTry '" + op + " --help' for more information.");

  const { files, home } = state;
  let stderr = "";
  for (const name of args) {
    const path = posix.resolve(state.cwd, name);
    const file = files[path];
    const fail = (reason) => {
      stderr +=
        (dirsOnly ? "rmdir: failed to remove '" : "rm: cannot remove '") + name + "': " + reason + "\n";
    };
    if (!name || file === undefined) {
      if (!force) fail("No such file or directory");
    } else if (
      ["/", "/home", home, "/tmp", "/etc", "/usr", "/var", "/opt"].includes(path) ||
      [".", ".."].includes(posix.basename(name))
    ) {
      fail("Operation not permitted");
    } else if (file !== null && (dirsOnly || name.endsWith("/"))) {
      fail("Not a directory");
    } else if (file === null && !dirsOnly && !recursive) {
      fail("Is a directory");
    } else {
      const children = Object.keys(files).filter((p) => p.startsWith(path + "/"));
      if (dirsOnly && children.length) {
        fail("Directory not empty");
        continue;
      }
      // Later commands in this same batch must see the same tree that
      // the machine will commit, including removal of descendants.
      for (const entry of [path, ...children]) {
        delete files[entry];
        delete state.modified[entry];
        delete state.modes[entry];
      }
      edits.push({ op: "remove", target: path, value: "" });
    }
  }
  return { stdout: "", stderr, exitCode: stderr ? 1 : 0 };
}

// Bare command names can be resolved without inference. This is the guest
// image's implicit software, never the host's PATH. Commands with shell
// syntax or arguments remain available to the general simulator.
const programs = new Set(
  (
    "alias bg bind break builtin caller cd command compgen complete compopt continue declare dirs " +
    "disown echo enable eval exec exit export fc fg getopts hash help history jobs kill let local " +
    "logout mapfile popd printf pushd pwd read readarray readonly return set shift shopt source " +
    "suspend test times trap type typeset ulimit umask unalias unset wait true false " +
    "if then else elif fi case esac for in do done while until function select time coproc " +
    "sh bash dash zsh fish env printenv which whereis whoami id groups users w who last logname " +
    "hostname hostnamectl uname arch uptime date timedatectl cal sleep clear reset tput stty tty " +
    "ls ll la l dir vdir tree find locate file stat realpath readlink dirname basename pathchk " +
    "cat head tail less more tac nl wc sort uniq cut paste join tr tee split fold fmt column rev " +
    "grep egrep fgrep rg sed awk gawk xargs diff cmp comm strings od hexdump base64 md5sum sha256sum " +
    "cp mv rm touch mkdir rmdir ln install chmod chown chgrp umount mount sync tar gzip gunzip xz zip unzip " +
    "df du lsblk blkid free vmstat iostat lscpu lspci lsusb lshw nproc getconf top htop btop ps pstree " +
    "pgrep pkill killall nice renice nohup watch timeout screen tmux dmesg journalctl systemctl service " +
    "sudo su passwd apt apt-get apt-cache dpkg snap man info nano vi vim nvim emacs git make cmake " +
    "gcc g++ cc clang gdb java node npm npx yarn pnpm go rustc cargo perl ruby jq bc openssl " +
    "ip ifconfig route ss netstat ping curl wget dig host nslookup ssh scp sftp rsync ssh-keygen " +
    "docker podman kubectl python python3 pip pip3 conda mamba uv poetry ipython jupyter " +
    "nvidia-smi nvcc nvtop nvidia-debugdump torchrun accelerate deepspeed tensorboard huggingface-cli " +
    "hf wandb vllm srun sbatch squeue sinfo shellie-example"
  ).split(" "),
);

function knownProgram(name, state) {
  if (programs.has(name) || Object.hasOwn(state.profile.software, name)) return true;
  if (
    ["package", "command", "alias", "function"].some((key) =>
      Object.hasOwn(state.facts, key + ":" + name),
    )
  )
    return true;
  const path = state.env.PATH ?? state.home + "/.local/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
  return path
    .split(":")
    .some((dir) => typeof state.files[posix.resolve(state.cwd, dir, name)] === "string");
}

// Readline inserts the common prefix and lists ambiguous matches on a
// second Tab. Only use data from this virtual machine, never the host disk.
export function complete(line, { profile, files, facts }, cwd) {
  const part = line.split(/[;|&]/).at(-1).trimStart();
  const token = /(?:^|\s)("[^"]*|'[^']*|[^\s'"]*)$/.exec(part)?.[1];
  if (token === undefined) return [[], ""];
  if (part === token && !token.includes("/")) {
    const names = new Set([...programs, ...Object.keys(profile.software)]);
    for (const key of Object.keys(facts)) {
      if (/^(alias|command|function):/.test(key)) names.add(key.slice(key.indexOf(":") + 1));
    }
    const matches = [...names]
      .filter((name) => /^[\w.+-]+$/.test(name) && name.startsWith(token))
      .sort();
    return [matches, token];
  }
  const quote = /^['"]/.test(token) ? token[0] : "";
  const word = token.slice(quote.length);
  const base = word.slice(0, word.lastIndexOf("/") + 1);
  const leaf = word.slice(base.length);
  const directory = posix.resolve(
    cwd,
    quote ? base : base.replace(/^~\//, "/home/" + profile.user + "/"),
  );
  const directoriesOnly = /^(?:cd|rmdir)\s/.test(part);
  const matches = [];
  for (const [path, value] of Object.entries(files)) {
    if (path === directory || posix.dirname(path) !== directory || (directoriesOnly && value !== null))
      continue;
    const name = posix.basename(path);
    if (!name.startsWith(leaf) || (name.startsWith(".") && !leaf.startsWith("."))) continue;
    const result = base + name + (value === null ? "/" : "");
    if (/['\x00-\x1f\x7f-\x9f]/.test(result)) continue;
    if (quote === '"' && !/["$\x60\\]/.test(result)) matches.push('"' + result + '"');
    else if (!quote && pathWord.test(result)) matches.push(result);
    else matches.push("'" + result.replace(/^~\//, "/home/" + profile.user + "/") + "'");
  }
  return [matches.sort(), token];
}

// Keep the common edit/save/print loop exact. More complex programs still
// go to the model along with the current contents of the virtual files.
function printScript(source) {
  let output = "";
  for (const line of source.replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    const call = /^print\(\s*(?:'([^'\\]*)'|"([^"\\]*)")\s*\)\s*(?:#.*)?$/.exec(line);
    if (!call) return;
    output += (call[1] ?? call[2]) + "\n";
  }
  return output;
}

// For a plain script invocation the virtual shell owns redirection, even
// when the program's stdout and side effects come from the model.
export function scriptRedirect({ command, files, cwd }) {
  const match = /^((?:python3?|bash|sh) +([\w./-]+)) +(>>?) *([\w./-]+)$/.exec(command.trim());
  if (!match) return;
  const source = posix.resolve(cwd, match[2]);
  const target = posix.resolve(cwd, match[4]);
  if (
    typeof files[source] !== "string" ||
    source === target ||
    files[target] === null ||
    files[posix.dirname(target)] !== null
  )
    return;
  return { command: match[1], target, prefix: match[3] === ">>" ? (files[target] ?? "") : "" };
}

function simple(command, state, edits) {
  const { files, home, cwd, profile } = state;
  const direct = probe(command, state) ?? literalOutput(command);
  if (direct !== undefined) return direct;
  if (command === "true" || command === ":") return "";
  if (command === "false") return { stdout: "", stderr: "", exitCode: 1 };
  if (command === "clear") return "\x1b[H\x1b[2J";
  if (/^[\w][\w.+-]*$/.test(command) && !knownProgram(command, state))
    return error("bash: " + command + ": command not found", 127);
  if (/^(?:rm|rmdir)(?: |$)/.test(command)) return removeEntries(command, state, edits);
  if (/^(mkdir|touch|cp|mv)$/.test(command)) {
    const missing = command === "touch" ? "missing file operand" : "missing operand";
    return error(command + ": " + missing + "\nTry '" + command + " --help' for more information.");
  }
  if (/^(?:vi|vim)(?:\s|$)/.test(command))
    return error("Vim requires an interactive SSH terminal (ssh -t).");
  const variable = /^echo +(?:\$(\?|\w+)|"\$(\?|\w+)")$/.exec(command);
  if (variable) {
    const key = variable[1] ?? variable[2];
    const env = {
      HOME: home,
      USER: profile.user,
      HOSTNAME: profile.hostname,
      ...state.env,
      PWD: cwd,
      "?": state.lastExitCode,
    };
    if (Object.hasOwn(env, key)) return env[key] + "\n";
  }
  const stat = /^stat +-c +(?:"([%ns ]+)"|'([%ns ]+)'|(%[ns])) +(.+)$/.exec(command);
  if (stat) {
    const format = stat[1] ?? stat[2] ?? stat[3];
    const names = stat[4].split(/ +/);
    if (
      /%(?![ns])/.test(format) ||
      !names.every((n) => pathWord.test(n) && typeof files[virtual(n, state)] === "string")
    )
      return;
    return names
      .map(
        (name) =>
          format.replace(/%[ns]/g, (match) =>
            match === "%n" ? name : String(Buffer.byteLength(files[virtual(name, state)])),
          ) + "\n",
      )
      .join("");
  }
  const quoted = /^(\w+)\s+(?:'([^']+)'|"([^"$\x60\\]+)")$/.exec(command);
  const [op, ...args] = quoted ? [quoted[1], quoted[2] ?? quoted[3]] : command.split(/\s+/);
  let flags = args[0]?.startsWith("-") ? args.shift() : "";
  if (["head", "tail"].includes(op) && flags === "-n" && /^\d+$/.test(args[0])) flags += args.shift();
  if (
    args.length > 1 &&
    args.every((n) => pathWord.test(n) && typeof files[virtual(n, state)] === "string")
  ) {
    if (op === "ls" && /^(-[aAld1h]+)?$/.test(flags))
      return args
        .sort()
        .map((n) => listing(state, virtual(n, state), n, flags))
        .join("");
    if (op === "cat" && !flags) return args.map((n) => files[virtual(n, state)]).join("");
  }
  if (args.length > 1 || (args.length && !quoted && !pathWord.test(args[0]))) return;
  const name = args[0] ?? (op === "cd" ? home : ".");
  const path = quoted ? posix.resolve(cwd, name) : virtual(name, state);
  const parent = posix.dirname(path);
  const file = files[path];
  const missing = file === undefined;
  // System directories contain implicit files supplied by the model.
  const managed = ["/home", "/tmp"].some((root) => path === root || path.startsWith(root + "/"));
  if (/^python3?$/.test(op) && args.length && !flags && profile.software.python) {
    if (missing && managed)
      return error(op + ": can't open file '" + path + "': [Errno 2] No such file or directory", 2);
    if (typeof file === "string") return printScript(file);
  }
  if (op === "ls" && /^(-[aAld1h]+)?$/.test(flags)) {
    if (!managed && (missing || (file === null && !["/", "/home"].includes(path)))) return;
    if (missing) return error("ls: cannot access '" + name + "': No such file or directory", 2);
    return listing(state, path, name, flags);
  }
  if (op === "cd" && !flags) {
    if (missing && !managed) return;
    if (file !== null)
      return error(
        "bash: cd: " + name + (missing ? ": No such file or directory" : ": Not a directory"),
      );
    state.cwd = path;
    edits.push({ op: "cd", target: path, value: "" });
    return "";
  }
  if (!args.length) return;
  if (["cat", "head", "tail", "wc"].includes(op)) {
    if (missing && !managed) return;
    if (missing || file === null)
      return error(op + ": " + name + (missing ? ": No such file or directory" : ": Is a directory"));
    return filter(file, op + (flags ? " " + flags : ""), name);
  }
  if (op === "mkdir" && (!flags || flags === "-p")) {
    if (!missing)
      return flags && file === null
        ? ""
        : error("mkdir: cannot create directory '" + name + "': File exists");
    if (!flags && files[parent] !== null)
      return error("mkdir: cannot create directory '" + name + "': No such file or directory");
    let p = path;
    const added = [];
    while (files[p] === undefined) {
      added.push(p);
      p = posix.dirname(p);
    }
    if (files[p] !== null)
      return error("mkdir: cannot create directory '" + name + "': Not a directory");
    for (const dir of added) files[dir] = null;
    edits.push({ op: "mkdir", target: path, value: "" });
    return "";
  }
  if (op === "touch" && !flags && managed && file !== null) {
    if (files[parent] !== null)
      return error("touch: cannot touch '" + name + "': No such file or directory");
    files[path] ??= "";
    edits.push({ op: "write", target: path, value: files[path] });
    return "";
  }
}

// Stage a whole command on a private snapshot. An unsupported stage discards
// all speculative edits before the original input goes to the model.
export function builtin(snapshot) {
  const parts = split(snapshot.command.trim());
  if (!parts) return;
  const state = {
    ...snapshot,
    home: "/home/" + snapshot.profile.user,
    files: { ...snapshot.files },
    modified: { ...snapshot.modified },
    modes: { ...snapshot.modes },
  };
  const edits = [];
  let stdout = "",
    stderr = "",
    exitCode = 0,
    skip = false;
  for (let i = 0; i < parts.length; i++) {
    let { text, op } = parts[i];
    if (skip) {
      skip = op !== ";" && op !== "\n";
      continue;
    }
    const previousEdits = edits.length;
    const result = simple(text, state, edits);
    if (result === undefined) return;
    let output = typeof result === "string" ? result : result.stdout;
    exitCode = result.exitCode ?? 0;
    stderr += result.stderr ?? "";
    while (op === "|") {
      if (!parts[++i] || /^(?:cd|touch|mkdir|rm|rmdir)\b/.test(text)) return;
      output = filter(output, parts[i].text);
      if (output === undefined) return;
      exitCode = 0;
      op = parts[i].op;
    }
    if (op === ">" || op === ">>") {
      const destination = parts[++i];
      if (!destination || !pathWord.test(destination.text) || [">", ">>", "|"].includes(destination.op))
        return;
      const target = virtual(destination.text, state);
      if (state.files[posix.dirname(target)] !== null || state.files[target] === null) return;
      const value = (op === ">>" ? (state.files[target] ?? "") : "") + output;
      if (value.length > 8192) throw new Error("Virtual file limit reached (8192 characters)");
      state.files[target] = value;
      edits.push({ op: "write", target, value });
      op = destination.op;
    } else stdout += output;
    for (const edit of edits.slice(previousEdits)) {
      if (edit.op === "write" || edit.op === "mkdir") state.modified[edit.target] = state.utc;
    }
    if (edits.length > 64 || stdout.length > 32768 || stderr.length > 8192)
      throw new Error("Virtual command limit reached");
    if (op === "&&" && !parts[i + 1]) return;
    skip = op === "&&" && exitCode !== 0;
    state.lastExitCode = exitCode;
  }
  return { stdout, stderr, exitCode, edits };
}
