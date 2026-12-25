import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { servePanel } from "../src/panel.js";

async function setup(t) {
  const dataDir = mkdtempSync(join(tmpdir(), "shellie-panel-"));
  const options = {
    dataDir,
    port: 0,
    agent() {
      assert.fail("Local panel test commands must skip inference");
    },
  };
  let panel = await servePanel(options);
  t.after(async () => {
    await panel.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const get = async () => (await fetch(panel.url + "/api/state")).json();
  const post = (action, config, origin = panel.url) =>
    fetch(panel.url + "/api/" + action, {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
  const { catalog } = await get();
  return {
    url: panel.url,
    get,
    post,
    config: { ...catalog.defaults, count: 2, gpu: "a100", vcpus: 48 },
    async restart() {
      await panel.close();
      panel = await servePanel(options);
    },
  };
}

test("console restores running SSH access and retains files across restarts", async (t) => {
  const { config, get, post, restart } = await setup(t);
  const { hostname } = config;
  const result = await post("create", config);
  assert.equal(result.status, 200);
  const [instance] = (await result.json()).instances;
  assert.ok(instance.running);
  assert.match(instance.fingerprint, /^SHA256:/);
  const profile = JSON.parse(readFileSync(instance.mcp.env.SHELLIE_PROFILE, "utf8"));
  assert.equal(profile.gpu.name, "NVIDIA A100-SXM4-80GB");
  assert.equal(profile.ramGiB, config.ram);
  assert.equal(profile.diskGiB, config.storage);
  const path = join(instance.mcp.env.SHELLIE_DATA, "ssh_config");
  const ssh = async (command) =>
    (await promisify(execFile)("ssh", ["-F", path, "shellie", command], { timeout: 4000 })).stdout;
  assert.equal(await ssh("hostname; nproc"), "atlas-01\n48\n");
  await ssh("echo note > readme");
  await restart();
  assert.equal(await ssh("cat readme"), "note\n");
  assert.equal((await post("stop", { hostname })).status, 200);
  await restart();
  const [stopped] = (await get()).instances;
  assert.equal(stopped.running, false);
  assert.equal(stopped.ssh, null);
  assert.equal((await post("start", { hostname })).status, 200);
  assert.equal(await ssh("cat readme"), "note\n");
  const [resumed] = (await get()).instances;
  assert.equal(resumed.fingerprint, instance.fingerprint);
});

test("console rejects invalid, cross-origin and duplicate deployments, and never serves keys", async (t) => {
  const { url, config, post, get } = await setup(t);
  assert.equal((await post("create", config, "https://example.org")).status, 403);
  for (const invalid of [
    { vcpus: 999 },
    { hostname: "../bad" },
    { gpu: "invalid" },
    { user: "root\n" },
    { extra: "value" },
  ]) {
    assert.equal((await post("create", { ...config, ...invalid })).status, 400);
  }
  assert.deepEqual((await get()).instances, []);
  assert.equal((await post("create", config)).status, 200);
  assert.equal((await post("create", config)).status, 409);
  assert.equal((await fetch(url + "/.shellie/instances/atlas-01/client_key")).status, 404);
  assert.equal((await post("create", { ...config, hostname: "atlas-02" })).status, 200);
  const [a, b] = (await get()).instances;
  assert.notEqual(a.fingerprint, b.fingerprint);
  assert.notEqual(a.port, b.port);
});

test("every GPU can deploy with matching guest memory, compute capability and software", async (t) => {
  const { get, post, config, url } = await setup(t);
  const { catalog } = await get();
  const entries = Object.entries(catalog.gpus);
  assert.equal(entries.length, 12);
  for (const [id, gpu] of entries) {
    assert.equal((await fetch(url + "/" + id + ".webp")).status, 200);
    const hostname = "test-" + id;
    const response = await post("create", { ...config, hostname, gpu: id });
    assert.equal(response.status, 200);
    const instance = (await response.json()).instances.find((i) => i.config.hostname === hostname);
    const profile = JSON.parse(readFileSync(instance.mcp.env.SHELLIE_PROFILE, "utf8"));
    assert.equal(profile.gpu.name, gpu.name);
    assert.equal(profile.gpu.memoryMiB, gpu.mib);
    assert.equal(profile.gpu.capability, gpu.capability);
    assert.equal(profile.software.torch, gpu.torch);
    assert.equal(profile.gpu.cuda, gpu.cuda);
    assert.equal(profile.architecture, id === "rubin" ? "aarch64" : "x86_64");
    if (id === "rubin") {
      assert.equal(profile.cpu, "NVIDIA Vera");
      assert.equal(profile.gpu.memoryMiB, 288 * 1024);
      assert.equal(profile.gpu.cuda, "13.4");
    }
    if (id === "b100") {
      assert.equal(profile.gpu.family, "Blackwell");
      assert.equal(gpu.experimental, true);
    }
    await post("stop", { hostname });
  }
});

test("direct SSH works without a client config or keys and preserves its endpoint across restarts", async (t) => {
  const { post, get, config, restart, url } = await setup(t);
  const { hostname } = config;
  const [row] = (await (await post("create", config)).json()).instances;
  assert.equal(row.ssh, "ssh -p " + row.port + " " + config.user + "@127.0.0.1");
  assert.match(row.hostFingerprint, /^SHA256:/);
  const credentials = await post("credential", { hostname });
  const { password } = await credentials.json();
  assert.equal(password.length, 24);
  assert.equal(JSON.stringify(await get()).includes(password), false);
  assert.equal((await fetch(url + "/instances/" + hostname + "/login")).status, 404);
  assert.equal((await post("credential", { hostname }, "https://example.org")).status, 403);
  assert.equal((await post("network", { hostname, host: "0.0.0.0" })).status, 409);

  // A test-only askpass helper supplies the prompt without using a key or
  // putting the password into command-line arguments or test output.
  const home = mkdtempSync(join(tmpdir(), "shellie-direct-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const helper = join(home, "askpass");
  writeFileSync(helper, '#!/bin/sh\nprintf "%s\\n" "$TEST_PASSWORD"\n', { mode: 0o700 });
  const run = (value) =>
    promisify(execFile)(
      "ssh",
      [
        "-o",
        "UserKnownHostsFile=" + join(home, "known_hosts"),
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "PubkeyAuthentication=no",
        "-o",
        "NumberOfPasswordPrompts=1",
        ...row.ssh.split(" ").slice(1),
        "hostname",
      ],
      {
        timeout: 5000,
        env: { ...process.env, SSH_ASKPASS: helper, SSH_ASKPASS_REQUIRE: "force", TEST_PASSWORD: value },
      },
    );
  await assert.rejects(run("invalid"), { code: 255 });
  assert.equal((await run(password)).stdout, hostname + "\n");
  await restart();
  const [restored] = (await get()).instances;
  assert.equal(restored.ssh, row.ssh);
  assert.equal(restored.hostFingerprint, row.hostFingerprint);
  assert.equal((await run(password)).stdout, hostname + "\n");
});
