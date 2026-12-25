// Virtual quantities are in binary units. Never probe the host for metrics.
export function idleGpuTable({ profile: { gpu }, gpus, utc }) {
  if (!gpus.length) return "No devices were found\n";
  const date = new Date(utc).toUTCString();
  const timestamp =
    date.slice(0, 3) +
    " " +
    date.slice(8, 11) +
    " " +
    date.slice(5, 7) +
    " " +
    date.slice(17, 25) +
    " " +
    date.slice(12, 16);
  const width = Math.max(31, gpu.name.length + 7);
  const rule = (ch) => "+" + [width, 26, 18].map((n) => ch.repeat(n)).join("+") + "+\n";
  const row = (a, b, c) => "|" + a.padEnd(width) + "|" + b.padEnd(26) + "|" + c.padEnd(18) + "|\n";
  const full = (text) => "| " + text.padEnd(width + 44) + " |\n";
  return (
    timestamp +
    "\n" +
    rule("-") +
    full(
      "NVIDIA-SMI " + gpu.driver + "   Driver Version: " + gpu.driver + "   CUDA Version: " + gpu.cuda,
    ) +
    rule("-") +
    row(" GPU  Name", " Memory-Usage", " GPU-Util  Compute") +
    rule("=") +
    gpus
      .map(
        (d) =>
          row(
            String(d.index).padStart(4) + "  " + d.name,
            " 0MiB / " + d["memory.total"] + "MiB",
            "    0%     Default",
          ) + rule("-"),
      )
      .join("") +
    "\n" +
    rule("-") +
    full("Processes:") +
    full("No running processes found") +
    rule("-")
  );
}

function human(mib, suffix = "") {
  if (mib === 0) return "0" + (suffix ? "B" : "");
  const unit = mib >= 1048576 ? "T" : mib >= 1024 ? "G" : "M";
  const value = mib / { T: 1048576, G: 1024, M: 1 }[unit];
  return (value < 10 ? value.toFixed(1) : Math.round(value)) + unit + suffix;
}

function memory(profile) {
  const total = profile.ramGiB * 1024;
  const used = Math.min(3072, Math.floor(total / 4));
  const cached = Math.min(5120, Math.floor(total / 4));
  return { total, used, cached, free: total - used - cached, available: total - used };
}

function free(profile, unit) {
  const { total, used, cached, free, available } = memory(profile);
  const show = (n) =>
    unit === "h"
      ? human(n, "i")
      : String(Math.floor(n * { k: 1024, m: 1, g: 1 / 1024, b: 1048576 }[unit]));
  const row = (label, values) =>
    label.padEnd(7) + values.map((n) => String(n).padStart(13)).join("") + "\n";
  return (
    row("", ["total", "used", "free", "shared", "buff/cache", "available"]) +
    row("Mem:", [total, used, free, 16, cached, available].map(show)) +
    row("Swap:", [0, 0, 0].map(show))
  );
}

function disk(profile, unit) {
  const total = profile.diskGiB * 1024;
  const used = Math.min(18432, Math.floor(total / 2));
  const fields = [total, used, total - used].map((n) => (unit === "h" ? human(n) : String(n * 1024)));
  const headings = [unit === "h" ? "Size" : "1K-blocks", "Used", "Avail"];
  const widths = headings.map((h, i) => Math.max(h.length, fields[i].length, 5));
  const cols = (values) => values.map((v, i) => v.padStart(widths[i])).join(" ");
  return (
    "Filesystem     " +
    cols(headings) +
    " Use% Mounted on\n" +
    "/dev/nvme0n1p1 " +
    cols(fields) +
    " " +
    (Math.ceil((used * 100) / total) + "%").padStart(4) +
    " /\n"
  );
}

export function hardware(command, profile) {
  const { hostname, kernel, architecture, cpu, logicalCpus, gpu, software } = profile;
  if (command === "hostname" || command === "uname -n" || command === "cat /etc/hostname")
    return hostname + "\n";
  if (command === "uname -m" || command === "arch") return architecture + "\n";
  if (command === "uname -r") return kernel + "\n";
  if (command === "uname" || command === "uname -s") return "Linux\n";
  if (command === "uname -a")
    return (
      "Linux " + hostname + " " + kernel + " #1 SMP PREEMPT_DYNAMIC " + architecture + " GNU/Linux\n"
    );
  if (["nproc", "nproc --all", "getconf _NPROCESSORS_ONLN"].includes(command)) return logicalCpus + "\n";
  if (command === "lscpu")
    return [
      ["Architecture:", architecture],
      ["CPU op-mode(s):", architecture === "aarch64" ? "64-bit" : "32-bit, 64-bit"],
      ["Byte Order:", "Little Endian"],
      ["CPU(s):", logicalCpus],
      ["On-line CPU(s) list:", logicalCpus === 1 ? "0" : "0-" + (logicalCpus - 1)],
      ["Model name:", cpu],
      ["Thread(s) per core:", 1],
      ["Core(s) per socket:", logicalCpus],
      ["Socket(s):", 1],
    ]
      .map(([k, v]) => k.padEnd(24) + v + "\n")
      .join("");
  const mem = /^free(?: +-(h|m|k|b|g))?$/.exec(command);
  if (mem) return free(profile, mem[1] ?? "k");
  const df = /^df(?: +-(h|k))?(?: +(?:\/|\.))?$/.exec(command);
  if (df) return disk(profile, df[1] ?? "k");
  if (/^grep +['"]?\^?MemTotal:?['"]? +\/proc\/meminfo$/.test(command)) {
    return "MemTotal:" + String(memory(profile).total * 1024).padStart(15) + " kB\n";
  }
  if (/^(?:\/usr\/local\/cuda\/bin\/)?nvcc +(?:--version|-V)$/.test(command)) {
    const release = gpu.cuda;
    const build = { 12.4: "131", "13.0": "88", 13.4: "48" }[release] ?? "0";
    return (
      "nvcc: NVIDIA (R) Cuda compiler driver\n" +
      "Cuda compilation tools, release " +
      release +
      ", V" +
      release +
      "." +
      build +
      "\n" +
      "Build cuda_" +
      release +
      ".r" +
      release +
      "/compiler." +
      build +
      "_0\n"
    );
  }
  if (/^python3? +(?:--version|-V)$/.test(command) && software.python)
    return "Python " + software.python + "\n";
}
