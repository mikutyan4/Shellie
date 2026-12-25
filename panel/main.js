"use strict";
const $ = (selector) => document.querySelector(selector);
const { format: number } = new Intl.NumberFormat("en-US");
const icon = (name) => `<i data-lucide="${name}"></i>`;
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const check = `<span class="check">${icon("check")}</span>`;
const status = (running) =>
  `<span class="status ${running ? "" : "stopped"}"><span class="dot"></span>${running ? "Running" : "Stopped"}</span>`;
const main = $("#main");
const modal = $("#modal");
const pages = {
  create: "Create instance",
  instances: "Instances",
  keys: "SSH keys",
  templates: "Templates",
  catalog: "GPU catalog",
};
const page = () => (Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : "create");
const refreshIcons = () => lucide.createIcons();
const templates = JSON.parse(localStorage.getItem("templates") || "[]");
let networks = [];
let catalog,
  instances,
  config,
  busy = false,
  notification;

function workspace() {
  const name = localStorage.getItem("workspace") || "My workspace";
  $("#workspace").textContent = name;
  $("#avatar").textContent = name[0].toUpperCase();
}
function toast(text) {
  clearTimeout(notification);
  $("#toast").textContent = text;
  $("#toast").classList.add("visible");
  notification = setTimeout(() => $("#toast").classList.remove("visible"), 3500);
}
async function request(action, data) {
  const res = await fetch(
    "/api/" + action,
    data
      ? {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(data),
        }
      : {},
  );
  const result = await res.json();
  if (!res.ok) throw new Error(result.error);
  if (result.networks) networks = result.networks;
  if (!result.instances) return result;
  instances = result.instances;
  if (result.catalog) catalog = result.catalog;
  $("#count").textContent = instances.length || "";
  return result;
}
function nextName() {
  let n = 1;
  while (instances.some((i) => i.config.hostname === `atlas-${String(n).padStart(2, "0")}`)) n++;
  return `atlas-${String(n).padStart(2, "0")}`;
}
const fresh = () => ({ ...catalog.defaults, hostname: nextName() });
function title(subtitle, actions = "") {
  return `<div class="title"><div><h1>${pages[page()]}</h1><p>${subtitle}</p></div><div class="title-actions">${actions}</div></div>`;
}
const button = (action, symbol, label, primary = false, id = "") =>
  `<button type="button" class="btn${primary ? " primary" : ""}" data-action="${action}" data-id="${esc(id)}">${icon(symbol)}${label}</button>`;
const head = (symbol, label, actions = "") =>
  `<div class="sectiontop"><h2>${icon(symbol)}${label}</h2>${actions}</div>`;
const simple = (action, symbol, label) =>
  `<button class="textbtn" type="button" data-action="${action}">${icon(symbol)}${label}</button>`;

function previewIds() {
  const ids = ["h100", "rubin", "b100"].filter((id) => catalog.gpus[id]);
  if (!ids.includes(config.gpu)) ids[0] = config.gpu;
  return ids;
}

function models(full = false) {
  const ids = full ? Object.keys(catalog.gpus) : previewIds();
  return `<div class="gpus">${ids
    .map((id) => {
      const gpu = catalog.gpus[id];
      return `<button class="gpu" type="button" data-action="gpu" data-id="${id}" aria-pressed="${config.gpu === id}">
      ${check}<img src="/${id}.webp" alt="">
      <b>${gpu.label}</b><span class="spec">${gpu.gb} GB ${gpu.memory}${gpu.experimental ? " · Preset" : ""}</span>
      <span class="price"><strong>$${gpu.rate.toFixed(2)}</strong> / hr</span>
      ${full ? `<span class="workload">${gpu.use ?? ""}</span>` : ""}
    </button>`;
    })
    .join("")}</div>`;
}
function compareGPUs() {
  return `<div class="comparison"><div class="compare-head"><span>GPU model</span><span>Architecture</span><span>Memory</span><span>$/hr</span></div>
    ${Object.entries(catalog.gpus)
      .map(
        ([
          id,
          gpu,
        ]) => `<button type="button" data-action="gpu" data-id="${id}" aria-pressed="${config.gpu === id}">
      <span><img src="/${id}.webp" alt="">${gpu.label}</span><span>${gpu.family ?? ""}</span>
      <span>${gpu.gb} GB ${gpu.memory}${gpu.experimental ? "*" : ""}</span><span>$${gpu.rate.toFixed(2)}</span></button>`,
      )
      .join("")}
    </div><p>* B100 uses an experimental memory preset. All rates are simulated.</p>`;
}
function refreshCards(expanded) {
  $("#cards").innerHTML = models(expanded);
  const toggle = $("#toggle");
  toggle.setAttribute("aria-expanded", expanded);
  toggle.innerHTML = expanded
    ? `Show fewer GPUs ${icon("chevron-up")}`
    : `View all ${Object.keys(catalog.gpus).length} GPUs ${icon("chevron-down")}`;
  refreshIcons();
}
function softwareInfo(gpu) {
  const cpu = $("select[name=cpu]");
  if (gpu.host && !cpu.disabled) {
    cpu.innerHTML = `<option>${gpu.host.cpu} (${gpu.host.architecture})</option>`;
    cpu.disabled = true;
  } else if (!gpu.host && cpu.disabled) {
    cpu.innerHTML = processorOptions();
    cpu.disabled = false;
  }
  $("#software").textContent =
    `Includes CUDA ${gpu.cuda ?? "12.4"}, Python 3.11 and PyTorch ${gpu.torch?.split("+")[0] ?? "2.5.1"}.`;
  const note = $("#gpu-note");
  note.textContent = gpu.host
    ? `Paired with ${gpu.host.cpu} (${gpu.host.architecture}) and CUDA ${gpu.cuda}.`
    : gpu.experimental
      ? "Experimental B100 configuration. The memory size is an illustrative preset."
      : "";
  note.hidden = !note.textContent;
}
function processorOptions() {
  return catalog.cpus
    .map((cpu, i) => `<option value="${i}" ${config.cpu === i ? "selected" : ""}>${cpu}</option>`)
    .join("");
}
function filterCatalog() {
  const query = $("#find").value.toLowerCase().trim();
  const sort = $("#order").value;
  const grid = main.querySelector(".gpus");
  const cards = [...grid.children];
  const order = Object.keys(catalog.gpus);
  const score = (id) =>
    sort === "rate"
      ? catalog.gpus[id].rate
      : sort === "memory"
        ? -catalog.gpus[id].gb
        : order.indexOf(id);
  cards.sort((a, b) => score(a.dataset.id) - score(b.dataset.id));
  for (const card of cards) {
    const gpu = catalog.gpus[card.dataset.id];
    card.hidden = ![gpu.name, gpu.label, gpu.family, `${gpu.gb} GB ${gpu.memory}`, gpu.use]
      .join(" ")
      .toLowerCase()
      .includes(query);
    grid.append(card);
  }
  $("#no-results").hidden = cards.some((card) => !card.hidden);
}

function details(c) {
  const gpu = catalog.gpus[c.gpu];
  const rows = [
    ["gpu", "GPU", `${c.count} × ${gpu.label}`],
    ["cpu", "CPU", `${number(c.vcpus)} vCPUs`],
    ["memory-stick", "Memory", `${number(c.ram)} GB`],
    ["hard-drive", "Storage", `${number(c.storage)} GB NVMe`],
    ["disc-3", "Image", catalog.images[c.image].label],
  ];
  return `<dl>${rows.map(([symbol, label, value]) => `<div><dt>${icon(symbol)}${label}</dt><dd>${value}</dd></div>`).join("")}</dl>`;
}
function summary(c) {
  const cost = c.count * catalog.gpus[c.gpu].rate;
  return `${details(c)}
    <div class="money">Estimated cost<div><strong>$${cost.toFixed(2)}</strong><span>/ hr</span></div></div>`;
}
function resource(key, label, symbol, unit, min, max) {
  const input = `min="${min}" max="${max}" value="${config[key]}" data-resource="${key}"`;
  return `<div class="control"><label for="${key}">${icon(symbol)}${label}</label>
    <input type="range" ${input} aria-label="${label} slider">
    <span class="units"><input id="${key}" type="number" required ${input}>${unit}</span></div>`;
}
function createView() {
  return `${title("Configure and deploy a simulated GPU server.", button("load", "layers-3", `Load template ${icon("chevron-down")}`))}
  <form id="create" class="layout">
    <div class="column">
      <section class="card">
        ${head("gpu", "GPU configuration", simple("compare", "columns-2", "Compare GPUs"))}
        <div id="cards">${models()}</div>
        <div class="expand"><button type="button" data-action="toggle" id="toggle" aria-controls="cards" aria-expanded="false">View all ${Object.keys(catalog.gpus).length} GPUs ${icon("chevron-down")}</button></div>
        <div class="secondary" id="gpu-note" hidden></div>
        <div class="quantity-label">GPU count <span id="total"></span></div>
        <div class="quantity">${[1, 2, 4, 8].map((n) => `<button type="button" data-action="quantity" data-id="${n}" aria-pressed="${config.count === n}">${n} GPU${n === 1 ? "" : "s"}</button>`).join("")}</div>
      </section>
      <section class="card">
        ${head("sliders-horizontal", "Compute resources", simple("reset", "rotate-ccw", "Reset"))}
        <div class="resources">
          ${resource("vcpus", "CPU", "cpu", "vCPUs", 1, 256)}
          ${resource("ram", "Memory", "memory-stick", "GB", 1, 2048)}
          ${resource("storage", "Storage", "hard-drive", "GB", 10, 8192)}
        </div>
      </section>
      <section class="card">
        ${head("disc-3", "System image")}
        <div class="images">${Object.entries(catalog.images)
          .map(
            ([id, image]) => `
          <button type="button" class="image" data-action="image" data-id="${id}" aria-pressed="${config.image === id}">
            <span class="os ${id === "debian12" ? "debian" : ""}">${icon(id === "debian12" ? "orbit" : "circle-dot-dashed")}</span>${image.label}
          </button>`,
          )
          .join("")}</div>
        <p class="secondary" id="software"></p>
      </section>
      <section class="card">
        ${head("server", "Instance details")}
        <div class="fields">
          <label>Instance name<input name="hostname" class="field" pattern="[a-z][a-z0-9\\-]{0,30}[a-z0-9]" title="Use 2–32 lowercase letters, digits or hyphens. Start with a letter and end with a letter or digit." required maxlength="32" value="${esc(config.hostname)}"></label>
          <label>SSH username<input name="user" class="field" pattern="[a-z_][a-z0-9_\\-]{0,31}" title="Use lowercase letters, digits, underscores or hyphens. Start with a letter or underscore." required maxlength="32" value="${esc(config.user)}"></label>
          <label class="full">Processor<span class="select"><select class="field" name="cpu">${processorOptions()}</select>${icon("chevron-down")}</span></label>
        </div>
        <div class="save">${simple("save", "bookmark", "Save as template")}</div>
      </section>
    </div>
    <aside class="card summary">
      <img class="hero" src="/server.webp" alt="Illustration of a virtual GPU server">
      <div class="box">
        <h2>Instance summary</h2>
        <div id="summary"></div>
        <button type="submit" class="btn primary deploy">${icon("rocket")}Deploy instance</button>
        <div class="disclaimer">${icon("shield-check")}Simulation only · No charges</div>
      </div>
    </aside>
  </form>`;
}
function updateSummary() {
  softwareInfo(catalog.gpus[config.gpu]);
  $("#total").textContent = `${config.count * catalog.gpus[config.gpu].gb} GB total VRAM`;
  $("#summary").innerHTML = summary(config);
  for (const range of document.querySelectorAll("input[type=range]")) {
    range.style.setProperty(
      "--progress",
      `${((range.value - range.min) / (range.max - range.min)) * 100}%`,
    );
  }
  for (const [key, value] of Object.entries({
    gpu: config.gpu,
    quantity: config.count,
    image: config.image,
  })) {
    for (const el of main.querySelectorAll(`[data-action="${key}"]`))
      el.setAttribute("aria-pressed", el.dataset.id === String(value));
  }
  refreshIcons();
}
const newButton = () => button("new", "plus", "Create instance", true);
function empty(symbol, label, message, actions) {
  return `<div class="empty card">${icon(symbol)}<h2>${label}</h2><p>${message}</p>${actions}</div>`;
}
function instancesView(keys = false) {
  const intro = title(
    keys
      ? "Dedicated Ed25519 keys are generated locally for each instance."
      : "Start, stop and connect to your simulated servers.",
    newButton(),
  );
  if (!instances.length)
    return (
      intro +
      empty(
        keys ? "key-round" : "server",
        keys ? "No SSH keys yet" : "No instances yet",
        "Deploy an instance to get a local SSH command and key.",
        newButton(),
      )
    );
  return (
    intro +
    `<div class="column">${instances
      .map((row) => {
        const c = row.config;
        return `<section class="card instance">
      <div class="row wrap"><h2>${icon(keys ? "key-round" : "server")}${esc(c.hostname)}${status(row.running)}</h2>
        <div class="tools">${!keys ? button("clone", "copy-plus", "Duplicate", false, c.hostname) : ""}
        ${row.running ? button("stop", "square", "Stop", false, c.hostname) + button("connect", "terminal", "Connect", true, c.hostname) : button("start", "play", "Start", true, c.hostname)}</div></div>
      ${keys ? `<p class="secondary">Public key fingerprint</p><code class="fingerprint">${esc(row.fingerprint || "Start this server to generate a key")}</code>` : details(c)}
      <div class="instancefoot">
        <span>${icon("terminal")} ${esc(c.user)}@${esc(c.hostname)}</span>
        <span>${row.running ? `${row.host} · Port ${row.port}` : "State saved"}</span>
        <span>Created ${new Date(row.created).toLocaleDateString()}</span>
      </div></section>`;
      })
      .join("")}</div>`
  );
}
function options() {
  return [
    { label: "H100 training cluster", values: catalog.defaults },
    {
      label: "A100 inference server",
      values: { ...catalog.defaults, gpu: "a100", count: 2, vcpus: 48, ram: 256, storage: 1024 },
    },
    {
      label: "RTX development box",
      values: { ...catalog.defaults, gpu: "rtx4090", count: 1, vcpus: 16, ram: 64, storage: 512 },
    },
    {
      label: "Vera Rubin compute node",
      values: { ...catalog.defaults, gpu: "rubin", image: "ubuntu24", count: 2, vcpus: 176, ram: 1024 },
    },
    {
      label: "B100 development node",
      values: { ...catalog.defaults, gpu: "b100", count: 4, vcpus: 96, ram: 512 },
    },
    ...templates,
  ];
}
function templateList() {
  const items = options();
  const builtInCount = items.length - templates.length;
  return `<div class="stack">${items
    .map(
      ({ label, values: c }, i) => `
    <div class="template"><button type="button" data-action="use" data-id="${i}">
      <img src="/${c.gpu}.webp" alt=""><span>${esc(label)}<small>${c.count} × ${catalog.gpus[c.gpu].label} · ${c.vcpus} vCPUs · ${c.ram} GB RAM</small></span>
      ${icon("chevron-right")}</button>
      ${i >= builtInCount ? `<button class="icon" aria-label="Delete template" data-action="remove" data-id="${i - builtInCount}">${icon("trash-2")}</button>` : ""}
    </div>`,
    )
    .join("")}</div>`;
}
function render() {
  const key = page();
  document.body.classList.remove("mobile-open");
  document.title = `${pages[key]} · Shellie`;
  $("#group").textContent = ["templates", "keys"].includes(key) ? "Management" : "Compute";
  $("#crumb").textContent = pages[key];
  for (const a of document.querySelectorAll("nav a")) a.classList.toggle("active", a.hash === "#" + key);
  if (key === "create") {
    main.innerHTML = createView();
    updateSummary();
  } else if (key === "catalog") {
    main.innerHTML =
      title("Select a model to configure your instance.", newButton()) +
      `<section class="card">${head("gpu", "Available accelerators", simple("compare", "columns-2", "Compare GPUs"))}
      <div class="catalog-controls">
        <input type="search" class="field" id="find" placeholder="Search GPUs, architecture or memory" aria-label="Search GPUs">
        <span class="select"><select class="field" id="order" aria-label="Sort GPUs">
          <option value="default">Recommended</option><option value="memory">Most VRAM</option><option value="rate">Lowest hourly rate</option>
        </select>${icon("chevron-down")}</span>
      </div>
      ${models(true)}
      <p id="no-results" hidden>No GPUs match this search.</p>
        <p class="footnote">Rates are illustrative per GPU-hour. Shellie simulates the selected hardware locally.</p></section>`;
  } else if (key === "templates") {
    main.innerHTML =
      title("Choose a starting configuration or reuse one you saved.", newButton()) +
      `<section class="card">${head("layers-3", "Instance templates")}${templateList()}</section>`;
  } else main.innerHTML = instancesView(key === "keys");
  refreshIcons();
}

function dialog(title, content, wide = false) {
  modal.classList.toggle("wide", wide);
  modal.innerHTML = `<div class="row"><h2 id="dialog-title">${title}</h2><button class="icon" data-action="close" aria-label="Close">${icon("x")}</button></div>${content}`;
  modal.setAttribute("aria-labelledby", "dialog-title");
  if (!modal.open) modal.showModal();
  refreshIcons();
}

function connect(row) {
  const c = row.config;
  const mcp = JSON.stringify({ mcpServers: { [c.hostname]: row.mcp } }, null, 2);
  const local = row.host === "127.0.0.1";
  dialog(
    "Connect to " + esc(c.hostname),
    `
    <div class="connect-state">${status(true)} ${local ? "This computer only" : "Private network enabled"}</div>
    <div class="endpoint"><div>Host IP<b>${row.host}</b></div><div>SSH port<b>${row.port}</b></div><div>Username<b>${esc(c.user)}</b></div></div>
    <h3>SSH command</h3>
    <div class="snippet"><code id="ssh-command">${esc(row.ssh)}</code></div>
    ${button("copy", "copy", "Copy SSH command", true, "ssh-command")}
    <h3>Instance password</h3>
    <p>Enter the generated password at the SSH prompt. Never use your personal password.</p>
    <div class="secret">
      <code id="password">••••••••••••••••</code>
      <button type="button" class="icon" data-action="reveal" data-id="${c.hostname}" aria-label="Show password">${icon("eye")}</button>
      <button type="button" class="icon" data-action="copy-secret" data-id="${c.hostname}" aria-label="Copy password">${icon("copy")}</button>
    </div>
    <details ${local ? "" : "open"}><summary>Network access</summary>
      <p>To connect from another machine, enable SSH on a private IP. Access lasts until you disable it or stop the instance. Only share on a trusted network.</p>
      <div class="network"><span class="select"><select aria-label="SSH network address" class="field" id="address">
        <option value="127.0.0.1">This computer only</option>
        ${networks.map(({ label, address }) => `<option value="${address}" ${address === row.host ? "selected" : ""}>${address} · ${esc(label)}</option>`).join("")}
      </select>${icon("chevron-down")}</span>
      ${button("network", "network", "Apply", false, c.hostname)}</div>
      <p class="secondary">The web panel stays local. Changing the network closes existing LAN sessions.</p>
    </details>
    <details><summary>VS Code &amp; SFTP</summary>
      <p>Open <code>/home/${esc(c.user)}</code> over SFTP using the host, port, username and password above. Files are shared with SSH and MCP.</p>
      <div class="snippet"><code id="sftp-command">sftp -P ${row.port} ${esc(c.user)}@${esc(row.host)}</code></div>
      ${button("copy", "copy", "Copy SFTP command", false, "sftp-command")}
      <h3>VS Code on this Linux computer</h3>
      <p>Run this in the Shellie project folder with SSHFS installed. Open the printed workspace in VS Code and use its Shellie terminal.</p>
      <div class="snippet"><code id="mount-command">npm run mount -- ${esc(c.hostname)}</code></div>
      ${button("copy", "copy", "Copy mount command", false, "mount-command")}
      <p class="secondary">Use small UTF-8 text files. Commands in the Shellie terminal are simulated. Local IDE tasks can run on this computer.</p>
    </details>
    <details><summary>SSH host key</summary><p>Verify the Ed25519 fingerprint before accepting a new host.</p>
      <code class="fingerprint">${esc(row.hostFingerprint)}</code></details>
    <details><summary>MCP client configuration</summary><div class="snippet"><pre id="client">${esc(mcp)}</pre></div>
      ${button("copy", "copy", "Copy JSON", false, "client")}</details>
    <p class="footnote">This instance is simulated. Try <code>hostname</code>, <code>nproc</code> or <code>nvidia-smi -L</code>.</p>`,
  );
}

function showCreate() {
  modal.close();
  if (page() === "create") render();
  else location.hash = "create";
  window.scrollTo(0, 0);
}
async function deploy(action, payload) {
  if (busy) return;
  busy = true;
  const stop = action === "stop";
  dialog(
    stop ? "Stopping instance" : "Starting instance",
    `<div class="loading">${icon("loader-circle")}${stop ? "Closing SSH sessions…" : "Preparing the local model and SSH access…"}</div>`,
  );
  try {
    await request(action, payload);
    if (action === "create") config = fresh();
    modal.close();
    if (action === "create" && page() !== "instances") location.hash = "instances";
    else render();
    if (!stop) connect(instances.find((row) => row.config.hostname === payload.hostname));
    else toast("Instance stopped. Files saved.");
  } catch (error) {
    dialog(
      "Could not " + action + " instance",
      `<p>${esc(error.message)}</p>${button("close", "x", "Close")}`,
    );
  } finally {
    busy = false;
  }
}
document.addEventListener("click", async (event) => {
  const el = event.target.closest("[data-action]");
  if (event.target.closest("#sidebar a")) document.body.classList.remove("mobile-open");
  if (event.target === modal && !busy) {
    const rect = modal.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    )
      modal.close();
  }
  if (!el || busy) return;
  const { action, id } = el.dataset;
  const instance = instances?.find((row) => row.config.hostname === id);
  switch (action) {
    case "menu":
      document.body.classList.toggle(
        matchMedia("(max-width: 1000px)").matches ? "mobile-open" : "collapsed",
      );
      break;
    case "close":
      modal.close();
      break;
    case "docs":
      dialog(
        "Using Shellie",
        `
      <h3>1. Create a server</h3><p>Choose the GPU, resources, system image and username. Each deployment uses a separate saved profile. The hourly prices are examples, and you will never be billed.</p>
      <h3>2. Connect locally</h3><p>Under Instances, choose Connect. Run the SSH command and use the generated instance password. Under Network access, you can enable a private IP for another machine. The panel must stay running.</p>
      <h3>3. Test your setup</h3><p>Try <code>nproc</code> or <code>nvidia-smi -L</code>. Every response comes from a model. Do not enter credentials. Simulated jobs use no real GPU. Files and machine facts are stored locally in SQLite.</p>
      <h3>Stopping and resuming</h3><p>Stop closes SSH sessions and retains data. Start reopens the instance. Duplicate to deploy a new configuration with a fresh filesystem.</p>`,
      );
      break;
    case "settings":
      dialog(
        "Workspace settings",
        `<form id="settings" class="stack">
      <label class="stack">Workspace name<input name="workspace" class="field" required maxlength="24" value="${esc($("#workspace").textContent)}"></label>
      <p>Workspace preferences and templates are saved in this browser. Instance data stays on the computer running the panel.</p>
      <button class="btn primary">Save settings</button></form>`,
      );
      break;
    case "load":
      dialog("Load template", templateList());
      break;
    case "save":
      if ($("#create").reportValidity())
        dialog(
          "Save as template",
          `<form id="save" class="stack">
        <label class="stack">Template name<input class="field" name="label" required maxlength="40" value="${esc(config.hostname)}"></label>
        <button class="btn primary">Save template</button></form>`,
        );
      break;
    case "use":
      config = { ...options()[Number(id)].values, hostname: nextName() };
      showCreate();
      break;
    case "remove":
      dialog(
        "Delete this template?",
        `<p>Existing instances and their files will stay intact.</p>
      ${button("delete", "trash-2", "Delete template", true, id)}`,
      );
      break;
    case "delete":
      templates.splice(Number(id), 1);
      localStorage.setItem("templates", JSON.stringify(templates));
      modal.close();
      render();
      break;
    case "toggle":
      refreshCards(el.getAttribute("aria-expanded") !== "true");
      if (el.getAttribute("aria-expanded") === "false") $("#cards").scrollIntoView({ block: "nearest" });
      break;
    case "compare":
      dialog("Compare GPUs", compareGPUs(), true);
      break;
    case "gpu":
    case "quantity":
    case "image":
      if (action === "quantity") config.count = Number(id);
      else config[action] = id;
      modal.close();
      if (page() === "create") {
        if (action === "gpu" && !$("#cards [data-id='" + id + "']")) refreshCards(false);
        updateSummary();
      } else showCreate();
      break;
    case "reset":
      for (const key of ["vcpus", "ram", "storage"]) config[key] = catalog.defaults[key];
      render();
      toast("Compute resources reset");
      break;
    case "connect":
      connect(instance);
      break;
    case "new":
      config = fresh();
      showCreate();
      break;
    case "clone":
      config = { ...instance.config, hostname: nextName() };
      showCreate();
      break;
    case "start":
      await deploy(action, { hostname: id });
      break;
    case "stop":
      dialog(
        `Stop ${esc(id)}?`,
        `<p>Any SSH connections will close. Your files and profile will be saved.</p>${button("confirmStop", "square", "Stop instance", true, id)}`,
      );
      break;
    case "confirmStop":
      await deploy("stop", { hostname: id });
      break;

    case "network": {
      el.disabled = true;
      try {
        await request("network", { hostname: id, host: $("#address").value });
        render();
        connect(instances.find((row) => row.config.hostname === id));
      } catch (error) {
        dialog("Could not change SSH access", `<p>${esc(error.message)}</p>`);
      }
      break;
    }
    case "reveal":
    case "copy-secret": {
      const output = $("#password");
      const show = el.getAttribute("aria-label") === "Show password";
      if (action === "reveal" && !show) {
        output.textContent = "••••••••••••••••";
        el.setAttribute("aria-label", "Show password");
        el.innerHTML = icon("eye");
      } else {
        try {
          const { password } = await request("credential", { hostname: id });
          if (!modal.open || !el.isConnected) return;
          if (action === "copy-secret") {
            await navigator.clipboard.writeText(password);
            el.innerHTML = icon("check");
            setTimeout(() => {
              el.innerHTML = icon("copy");
              refreshIcons();
            }, 2000);
          } else {
            output.textContent = password;
            el.setAttribute("aria-label", "Hide password");
            el.innerHTML = icon("eye-off");
          }
        } catch {
          output.textContent = "Unable to copy or display. Reopen Connect and try Show password.";
        }
      }
      refreshIcons();
      break;
    }

    case "copy":
      try {
        await navigator.clipboard.writeText($("#" + id).textContent);
        el.textContent = "Copied";
      } catch {
        const range = document.createRange();
        range.selectNodeContents($("#" + id));
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        el.textContent = "Selection ready to copy";
      }
      break;
    case "retry":
      location.reload();
      break;
  }
});
main.addEventListener("input", ({ target }) => {
  if (["find", "order"].includes(target.id)) return filterCatalog();
  const key = target.dataset.resource;
  if (key) {
    if (!target.validity.valid) return;
    config[key] = target.valueAsNumber;
    for (const input of main.querySelectorAll(`[data-resource="${key}"]`)) input.value = config[key];
    updateSummary();
  } else if (target.name)
    config[target.name] = target.name === "cpu" ? Number(target.value) : target.value;
});
document.addEventListener("submit", (event) => {
  event.preventDefault();
  const form = event.target;
  const data = new FormData(form);
  if (form.id === "create") return deploy("create", { ...config });
  if (form.id === "settings") {
    localStorage.setItem("workspace", data.get("workspace").trim());
    workspace();
  } else if (form.id === "save") {
    templates.push({ label: data.get("label").trim() || config.hostname, values: { ...config } });
    localStorage.setItem("templates", JSON.stringify(templates));
    toast("Template saved");
  }
  modal.close();
});
modal.addEventListener("close", () => {
  if (!modal.open) modal.replaceChildren();
});
modal.addEventListener("cancel", (event) => {
  if (busy) event.preventDefault();
});
window.addEventListener("hashchange", () => {
  if (catalog) render();
  window.scrollTo(0, 0);
});
async function refresh() {
  try {
    const previous = JSON.stringify(instances);
    await request("state");
    if (!config) {
      config = fresh();
      render();
    } else if (["instances", "keys"].includes(page()) && previous !== JSON.stringify(instances))
      render();
    $("#health").textContent = "Local server online";
    document.body.classList.remove("offline");
  } catch {
    $("#health").textContent = "Server offline";
    document.body.classList.add("offline");
    if (!config)
      main.innerHTML = empty(
        "server-off",
        "Server unavailable",
        "Start the local Shellie panel and retry.",
        button("retry", "refresh-cw", "Retry"),
      );
    refreshIcons();
  }
}
workspace();
refresh();
setInterval(() => {
  if (!busy && !document.hidden) refresh();
}, 10000);
