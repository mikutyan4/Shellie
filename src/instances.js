import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import ssh2 from "ssh2";
import { z } from "zod";
import { Machine, defaultProfile } from "./machine.js";
import { serveSsh } from "./ssh.js";
import { localAgent } from "./agent.js";
import { ready, startModel } from "./model.js";
import { gpus } from "./gpus.js";

export const catalog = {
  gpus,
  images: {
    ubuntu22: { label: "Ubuntu 22.04 LTS", os: "Ubuntu 22.04.5 LTS", kernel: "6.8.0-52-generic" },
    ubuntu24: { label: "Ubuntu 24.04 LTS", os: "Ubuntu 24.04.1 LTS", kernel: "6.8.0-51-generic" },
    debian12: { label: "Debian 12", os: "Debian GNU/Linux 12 (bookworm)", kernel: "6.1.0-28-amd64" },
  },
  cpus: ["AMD EPYC 9654 96-Core Processor", "Intel(R) Xeon(R) Platinum 8480+"],
  defaults: {
    hostname: "atlas-01",
    user: "researcher",
    gpu: "h100",
    count: 8,
    vcpus: 192,
    ram: 1024,
    storage: 3840,
    image: "ubuntu22",
    cpu: 0,
  },
};

const name = z.string().regex(/^[a-z][a-z0-9-]{0,30}[a-z0-9]$/);
const configSchema = z.strictObject({
  hostname: name,
  user: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/),
  gpu: z.enum(Object.keys(catalog.gpus)),
  count: z.union([1, 2, 4, 8].map((n) => z.literal(n))),
  vcpus: z.int().min(1).max(256),
  ram: z.int().min(1).max(2048),
  storage: z.int().min(10).max(8192),
  image: z.enum(Object.keys(catalog.images)),
  cpu: z
    .int()
    .min(0)
    .max(catalog.cpus.length - 1),
});

function profileFor(config) {
  const base = JSON.parse(readFileSync(defaultProfile, "utf8"));
  const gpu = catalog.gpus[config.gpu];
  const image = catalog.images[config.image];
  return {
    ...base,
    hostname: config.hostname,
    user: config.user,
    os: image.os,
    kernel: image.kernel,
    cpu: gpu.host?.cpu ?? catalog.cpus[config.cpu],
    architecture: gpu.host?.architecture ?? base.architecture,
    logicalCpus: config.vcpus,
    ramGiB: config.ram,
    diskGiB: config.storage,
    gpu: {
      count: config.count,
      name: gpu.name,
      memoryMiB: gpu.mib,
      driver: gpu.driver,
      cuda: gpu.cuda,
      capability: gpu.capability,
      family: gpu.family,
    },
    software: { ...base.software, torch: gpu.torch },
  };
}

export class PanelError extends Error {}

export function privateAddresses() {
  return Object.entries(networkInterfaces()).flatMap(([label, records]) =>
    records
      .filter(
        (r) =>
          r.family === "IPv4" &&
          !r.internal &&
          /^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(r.address),
      )
      .map((r) => ({ label, address: r.address })),
  );
}

function loginPassword(dir) {
  const path = join(dir, "login");
  if (!existsSync(path))
    writeFileSync(path, randomBytes(18).toString("base64url"), { flag: "wx", mode: 0o600 });
  const value = readFileSync(path);
  if (!/^[A-Za-z0-9_-]{24}$/.test(value.toString()))
    throw new PanelError("Invalid instance login file.");
  return value;
}

function savedPort(dir) {
  const path = join(dir, "ssh_config");
  if (!existsSync(path)) return 0;
  const port = Number(readFileSync(path, "utf8").match(/^\s*Port (\d+)$/m)?.[1]);
  return port >= 1024 && port <= 65535 ? port : 0;
}

export class Instances {
  #active = new Map();
  #busy = new Set();
  #stopModel;
  #starting;

  constructor(root, agent) {
    this.root = root;
    mkdirSync(root, { mode: 0o700, recursive: true });
    this.agent =
      agent ?? localAgent({ port: process.env.SHELLIE_MODEL_PORT, model: process.env.SHELLIE_MODEL });
    this.useLocalModel = !agent;
  }

  async #ensureModel() {
    if (!this.useLocalModel || (await ready())) return;
    this.#starting ??= startModel()
      .then((stop) => {
        this.#stopModel = stop;
      })
      .catch((error) => {
        throw new PanelError(error.message);
      })
      .finally(() => {
        this.#starting = undefined;
      });
    await this.#starting;
  }

  list() {
    const rows = [];
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !name.safeParse(entry.name).success) continue;
      const dir = join(this.root, entry.name);
      if (!existsSync(join(dir, "instance.json"))) continue;
      const metadata = JSON.parse(readFileSync(join(dir, "instance.json"), "utf8"));
      const active = this.#active.get(entry.name);
      const keyFile = join(dir, "client_key");
      let fingerprint;
      if (existsSync(keyFile)) {
        const key = ssh2.utils.parseKey(readFileSync(keyFile));
        if (!(key instanceof Error)) {
          fingerprint =
            "SHA256:" +
            createHash("sha256").update(key.getPublicSSH()).digest("base64").replace(/=+$/, "");
        }
      }
      const host = active?.address() ?? "127.0.0.1";
      const port = active?.server.address()?.port ?? savedPort(dir);
      rows.push({
        ...metadata,
        fingerprint,
        running: Boolean(active),
        host,
        port,
        hostFingerprint: active?.fingerprint,
        ssh: active ? `ssh -p ${port} ${metadata.config.user}@${host}` : null,
        mcp: {
          command: process.execPath,
          args: [fileURLToPath(new URL("./cli.js", import.meta.url)), "mcp"],
          env: {
            SHELLIE_DATA: dir,
            SHELLIE_PROFILE: join(dir, "profile.json"),
            SHELLIE_MODEL_PORT: process.env.SHELLIE_MODEL_PORT ?? "18473",
            SHELLIE_MODEL: process.env.SHELLIE_MODEL ?? "shellie-local",
          },
        },
      });
    }
    return rows.sort((a, b) => b.created - a.created);
  }

  credential(input) {
    const { hostname } = z.strictObject({ hostname: name }).parse(input);
    const active = this.#active.get(hostname);
    if (!active) throw new PanelError("Start the instance first.");
    return { password: active.password.toString() };
  }

  async change(action, input) {
    const config =
      action === "create"
        ? configSchema.parse(input)
        : action === "network"
          ? z.strictObject({ hostname: name, host: z.ipv4() }).parse(input)
          : z.strictObject({ hostname: name }).parse(input);
    const id = config.hostname;
    if (this.#busy.has(id)) throw new PanelError("This instance is changing. Try again shortly.");
    this.#busy.add(id);
    const dir = join(this.root, id);
    const profilePath = join(dir, "profile.json");
    const marker = join(dir, "running");
    try {
      if (action === "create") {
        if (existsSync(dir)) throw new PanelError("Instance name already exists. Choose another name.");
        await this.#ensureModel();
        mkdirSync(dir, { mode: 0o700 });
        writeFileSync(profilePath, JSON.stringify(profileFor(config), null, 2));
        writeFileSync(join(dir, "instance.json"), JSON.stringify({ config, created: Date.now() }));
      } else if (!this.list().some((row) => row.config.hostname === id)) {
        throw new PanelError("Instance not found.");
      }
      const active = this.#active.get(id);
      if (action === "network") {
        if (!active) throw new PanelError("Start the instance first.");
        if (
          config.host !== "127.0.0.1" &&
          !privateAddresses().some((item) => item.address === config.host)
        ) {
          throw new PanelError("Select a private IP on this computer.");
        }
        if (active.address() !== config.host) await active.share(config.host);
      } else if (action === "stop") {
        if (existsSync(marker)) unlinkSync(marker);
        if (active) {
          this.#active.delete(id);
          await active.stop();
          active.machine.close();
        }
      } else if (!active) {
        if (action !== "create") await this.#ensureModel();
        const machine = new Machine({ dataDir: dir, profilePath, agent: this.agent });
        let ssh;
        try {
          const password = loginPassword(dir);
          ssh = await serveSsh(machine, dir, savedPort(dir), password);
          writeFileSync(marker, "");
          this.#active.set(id, { machine, password, ...ssh });
        } catch (error) {
          await ssh?.stop();
          machine.close();
          if (error.code === "EADDRINUSE")
            throw new PanelError("The saved SSH port is busy. Free the port and retry.");
          throw error;
        }
      }
      return this.list();
    } finally {
      this.#busy.delete(id);
    }
  }

  async restore() {
    for (const {
      config: { hostname },
    } of this.list()) {
      if (existsSync(join(this.root, hostname, "running"))) {
        try {
          await this.change("start", { hostname });
        } catch (error) {
          console.error("Could not resume", hostname, error.message);
        }
      }
    }
  }

  async close() {
    for (const active of this.#active.values()) {
      await active.stop();
      active.machine.close();
    }
    this.#active.clear();
    this.#stopModel?.();
  }
}
