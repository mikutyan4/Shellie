// Local operator tool. No guest paths or guest-provided commands are executed.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(process.env.SHELLIE_DATA || fileURLToPath(new URL("../.shellie", import.meta.url)));

function run(action, host) {
  if (!["mount", "unmount"].includes(action) || !/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/.test(host ?? ""))
    throw new Error("Use npm run mount -- INSTANCE or npm run unmount -- INSTANCE");
  const instance = join(root, "instances", host);
  const config = join(instance, "ssh_config");
  const folder = join(root, "workspaces", host);
  const workspace = folder + ".code-workspace";
  const label = "shellie-" + host;
  if (!existsSync(config)) throw new Error("No such instance. Check the name in the panel.");
  if (process.platform !== "linux")
    throw new Error("This mount helper requires Linux. Use an SFTP client on other systems.");
  const mounted = spawnSync(
    "findmnt",
    ["--noheadings", "--output", "FSTYPE,SOURCE", "--mountpoint", folder],
    { encoding: "utf8" },
  );
  if (mounted.error) throw mounted.error;
  if (
    !mounted.status &&
    mounted.stdout
      .trim()
      .split("\n")
      .some((line) => line.trim().replace(/\s+/g, " ") !== "fuse.sshfs " + label)
  )
    throw new Error("The workspace folder is already used by a different mount.");
  if (action === "unmount") {
    if (!mounted.status) execFileSync("fusermount3", ["-u", folder], { stdio: "inherit" });
    console.log("Disconnected", folder);
    return;
  }

  if (!existsSync(join(instance, "running")))
    throw new Error("Start this instance in the Shellie panel first.");
  if (mounted.status) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!lstatSync(folder).isDirectory() || readdirSync(folder).length)
      throw new Error("Refusing to hide existing local files at " + folder);
    const local = join(root, "tools", "sshfs");
    const sshfs = existsSync(local) ? local : "sshfs";
    // Avoid stale reads when a separate SSH, Vim or MCP session changes a file.
    const options = [
      "fsname=" + label,
      "direct_io",
      "dir_cache=no",
      "attr_timeout=0",
      "entry_timeout=0",
      "negative_timeout=0",
      "sshfs_sync",
      "reconnect",
      "nosuid",
      "nodev",
      "noexec",
      "ConnectTimeout=6",
      "ServerAliveInterval=15",
    ];
    const result = spawnSync(sshfs, ["-F", config, "shellie:", folder, "-o", options.join(",")], {
      stdio: "inherit",
    });
    if (result.error?.code === "ENOENT") throw new Error("Install sshfs and fuse3, then retry.");
    if (result.error || result.status)
      throw new Error("Mount failed. Check SSHFS and make sure the panel is running.");
  }

  const profile = "Shellie · " + host;
  const project = {
    folders: [{ name: host + " (Shellie simulation)", path: folder }],
    settings: {
      "terminal.integrated.profiles.linux": {
        [profile]: { path: "/usr/bin/ssh", args: ["-F", config, "-tt", "shellie"], overrideName: true },
      },
      "terminal.integrated.defaultProfile.linux": profile,
      "git.openRepositoryInParentFolders": "never",
    },
  };
  if (!existsSync(workspace))
    writeFileSync(workspace, JSON.stringify(project, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  const { user } = JSON.parse(readFileSync(join(instance, "profile.json")));
  console.log("Mounted /home/" + user + " at", folder);
  console.log("Open this workspace in VS Code:", workspace);
  console.log("Use the " + profile + " terminal. Run whoami to check the simulated login.");
}
try {
  run(...process.argv.slice(2));
} catch (error) {
  console.error("Shellie:", error.message);
  process.exitCode = 1;
}
