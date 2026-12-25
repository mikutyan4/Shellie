"use strict";
const $ = (selector) => document.querySelector(selector);
// Translate only UI copy. Values from users, the guest and connection
// commands stay in their original form, even if they match a label.
let locale = localStorage.getItem("language") === "zh-CN" ? "zh-CN" : "en";
const t = (en, zh) => (locale === "zh-CN" ? zh : en);
const number = (value) => value.toLocaleString(locale);

const workloads = {
  rubin: "前沿大模型训练",
  b300: "高吞吐量推理",
  b200: "FP4 训练与推理",
  b100: "实验性配置",
  h200: "长上下文推理",
  h100: "大规模训练",
  a100: "训练与推理",
  l40s: "视频与生成式 AI",
  l4: "高效推理",
  pro6000: "专业渲染",
  rtx5090: "本地 AI 开发",
  rtx4090: "渲染与原型设计",
};

const panelErrors = new Map([
  ["Invalid instance login file.", "实例登录文件无效。"],
  ["Start the instance first.", "请先启动实例。"],
  ["This instance is changing. Try again shortly.", "实例正在更新，请稍后重试。"],
  ["Instance name already exists. Choose another name.", "实例名称已存在，请换一个名称。"],
  ["Instance not found.", "找不到该实例。"],
  ["Select a private IP on this computer.", "请选择本机的内网 IP 地址。"],
  [
    "The saved SSH port is busy. Free the port and retry.",
    "原来的 SSH 端口已被占用，请释放该端口后重试。",
  ],
  [
    "Set SHELLIE_LLAMA_SERVER and SHELLIE_GGUF in .env first. See .env.example.",
    "请参照 .env.example，在 .env 中设置 SHELLIE_LLAMA_SERVER 和 SHELLIE_GGUF。",
  ],
  ["Local model stopped during startup.", "本地模型在启动过程中退出。"],
  ["Timed out starting local model.", "本地模型启动超时。"],
  ["Configuration too large.", "配置内容过大。"],
  ["Local access only.", "仅限本机访问。"],
  ["Use the local console to change instances.", "请在本机控制台中更改实例。"],
  ["Not found.", "找不到请求的资源。"],
  ["Check your instance settings.", "请检查实例配置。"],
  ["Could not complete the operation. Check the panel log.", "操作失败，请查看控制台日志。"],
  ["Failed to fetch", "无法连接到本地控制台，请检查服务是否正在运行。"],
]);
const errorText = (message) => esc(t(message, panelErrors.get(message) ?? message));

const icon = (name) => `<i data-lucide="${name}"></i>`;
const esc = (value) =>
  String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
const check = `<span class="check">${icon("check")}</span>`;
const status = (running) =>
  `<span class="status ${running ? "" : "stopped"}"><span class="dot"></span>${running ? t("Running", "运行中") : t("Stopped", "已停止")}</span>`;
const main = $("#main");
const modal = $("#modal");
const pages = () => ({
  create: t("Create instance", "创建实例"),
  instances: t("Instances", "实例"),
  keys: t("SSH keys", "SSH 密钥"),
  templates: t("Templates", "模板"),
  catalog: t("GPU catalog", "GPU 目录"),
});
const page = () => (Object.hasOwn(pages(), location.hash.slice(1)) ? location.hash.slice(1) : "create");
const refreshIcons = () => lucide.createIcons();
const templates = JSON.parse(localStorage.getItem("templates") || "[]");
let networks = [];
let catalog,
  instances,
  config,
  busy = false,
  notification;

function workspace() {
  const name = localStorage.getItem("workspace") || t("My workspace", "我的工作区");
  $("#workspace").textContent = name;
  $("#avatar").textContent = name[0].toUpperCase();
}
const labels = [...document.querySelectorAll("[data-zh]")].map((el) => [el, el.textContent]);
function localizeLayout() {
  document.documentElement.lang = locale;
  for (const [el, english] of labels) el.textContent = t(english, el.dataset.zh);
  $(".shade").setAttribute("aria-label", t("Close navigation", "关闭导航"));
  $(".crumbs .icon").setAttribute("aria-label", t("Toggle navigation", "切换导航"));
  $("#language").lang = t("zh-CN", "en");
  $("#language span").textContent = t("中文", "English");
  $("#language").title = t("切换到简体中文", "Switch to English");
  $("#health").textContent = document.body.classList.contains("offline")
    ? t("Server offline", "服务离线")
    : config
      ? t("Local server online", "本地服务在线")
      : t("Connecting", "正在连接");
  workspace();
}
function changeLanguage() {
  locale = t("zh-CN", "en");
  localStorage.setItem("language", locale);
  localizeLayout();
  $("#toast").classList.remove("visible");
  if (!config) return refresh();

  // Config already tracks valid edits. Keep unfinished fields and view
  // controls too, without changing the instance or making an API request.
  const expanded = $("#toggle")?.getAttribute("aria-expanded") === "true";
  const query = $("#find")?.value;
  const order = $("#order")?.value;
  const pending = [...main.querySelectorAll('input[type="number"]:invalid')];
  render();
  if (expanded) refreshCards(true);
  for (const input of pending) document.getElementById(input.id).value = input.value;
  if (query !== undefined) {
    $("#find").value = query;
    $("#order").value = order;
    filterCatalog();
  }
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
  return `<div class="title"><div><h1>${pages()[page()]}</h1><p>${subtitle}</p></div><div class="title-actions">${actions}</div></div>`;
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
      <b>${gpu.label}</b><span class="spec">${gpu.gb} GB ${gpu.memory}${gpu.experimental ? t(" · Preset", " · 预设") : ""}</span>
      <span class="price"><strong>$${gpu.rate.toFixed(2)}</strong> / ${t("hr", "小时")}</span>
      ${full ? `<span class="workload">${t(gpu.use, workloads[id] ?? gpu.use)}</span>` : ""}
    </button>`;
    })
    .join("")}</div>`;
}
function compareGPUs() {
  return `<div class="comparison"><div class="compare-head"><span>${t("GPU model", "GPU 型号")}</span><span>${t("Architecture", "架构")}</span><span>${t("Memory", "显存")}</span><span>${t("$/hr", "美元/小时")}</span></div>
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
    </div><p>${t("* B100 uses an experimental memory preset. All rates are simulated.", "* B100 使用实验性显存预设。所有价格仅供模拟。")}</p>`;
}
function allGPUs() {
  const n = Object.keys(catalog.gpus).length;
  return t(`View all ${n} GPUs`, `查看全部 ${n} 款 GPU`);
}
function refreshCards(expanded) {
  $("#cards").innerHTML = models(expanded);
  const toggle = $("#toggle");
  toggle.setAttribute("aria-expanded", expanded);
  toggle.innerHTML = expanded
    ? `${t("Show fewer GPUs", "收起 GPU 列表")} ${icon("chevron-up")}`
    : `${allGPUs()} ${icon("chevron-down")}`;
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
  const cuda = gpu.cuda ?? "12.4";
  const torch = gpu.torch?.split("+")[0] ?? "2.5.1";
  $("#software").textContent = t(
    `Includes CUDA ${cuda}, Python 3.11 and PyTorch ${torch}.`,
    `预装 CUDA ${cuda}、Python 3.11 和 PyTorch ${torch}。`,
  );
  const note = $("#gpu-note");
  note.textContent = gpu.host
    ? t(
        `Paired with ${gpu.host.cpu} (${gpu.host.architecture}) and CUDA ${cuda}.`,
        `搭配 ${gpu.host.cpu}（${gpu.host.architecture}）和 CUDA ${cuda}。`,
      )
    : gpu.experimental
      ? t(
          "Experimental B100 configuration. The memory size is an illustrative preset.",
          "B100 为实验性配置，显存容量仅供演示。",
        )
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
    card.hidden = ![
      gpu.name,
      gpu.label,
      gpu.family,
      `${gpu.gb} GB ${gpu.memory}`,
      gpu.use,
      workloads[card.dataset.id],
    ]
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
    ["memory-stick", t("Memory", "内存"), `${number(c.ram)} GB`],
    ["hard-drive", t("Storage", "存储"), `${number(c.storage)} GB NVMe`],
    ["disc-3", t("Image", "系统镜像"), catalog.images[c.image].label],
  ];
  return `<dl>${rows.map(([symbol, label, value]) => `<div><dt>${icon(symbol)}${label}</dt><dd>${value}</dd></div>`).join("")}</dl>`;
}
function summary(c) {
  const cost = c.count * catalog.gpus[c.gpu].rate;
  return `${details(c)}
    <div class="money">${t("Estimated cost", "预估费用")}<div><strong>$${cost.toFixed(2)}</strong><span>/ ${t("hr", "小时")}</span></div></div>`;
}
function resource(key, label, symbol, unit, min, max) {
  const input = `min="${min}" max="${max}" value="${config[key]}" data-resource="${key}"`;
  return `<div class="control"><label for="${key}">${icon(symbol)}${label}</label>
    <input type="range" ${input} aria-label="${label}${t(" slider", "滑块")}">
    <span class="units"><input id="${key}" type="number" required ${input}>${unit}</span></div>`;
}
function createView() {
  return `${title(t("Configure and deploy a simulated GPU server.", "配置并部署一台模拟 GPU 服务器。"), button("load", "layers-3", `${t("Load template", "加载模板")} ${icon("chevron-down")}`))}
  <form id="create" class="layout">
    <div class="column">
      <section class="card">
        ${head("gpu", t("GPU configuration", "GPU 配置"), simple("compare", "columns-2", t("Compare GPUs", "对比 GPU")))}
        <div id="cards">${models()}</div>
        <div class="expand"><button type="button" data-action="toggle" id="toggle" aria-controls="cards" aria-expanded="false">${allGPUs()} ${icon("chevron-down")}</button></div>
        <div class="secondary" id="gpu-note" hidden></div>
        <div class="quantity-label">${t("GPU count", "GPU 数量")} <span id="total"></span></div>
        <div class="quantity">${[1, 2, 4, 8].map((n) => `<button type="button" data-action="quantity" data-id="${n}" aria-pressed="${config.count === n}">${n} ${t(n === 1 ? "GPU" : "GPUs", "张 GPU")}</button>`).join("")}</div>
      </section>
      <section class="card">
        ${head("sliders-horizontal", t("Compute resources", "计算资源"), simple("reset", "rotate-ccw", t("Reset", "重置")))}
        <div class="resources">
          ${resource("vcpus", "CPU", "cpu", "vCPUs", 1, 256)}
          ${resource("ram", t("Memory", "内存"), "memory-stick", "GB", 1, 2048)}
          ${resource("storage", t("Storage", "存储"), "hard-drive", "GB", 10, 8192)}
        </div>
      </section>
      <section class="card">
        ${head("disc-3", t("System image", "系统镜像"))}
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
        ${head("server", t("Instance details", "实例信息"))}
        <div class="fields">
          <label>${t("Instance name", "实例名称")}<input name="hostname" class="field" pattern="[a-z][a-z0-9\\-]{0,30}[a-z0-9]" title="${t("Use 2–32 lowercase letters, digits or hyphens. Start with a letter and end with a letter or digit.", "请输入 2 至 32 个小写字母、数字或连字符。以字母开头，以字母或数字结尾。")}" required maxlength="32" value="${esc(config.hostname)}"></label>
          <label>${t("SSH username", "SSH 用户名")}<input name="user" class="field" pattern="[a-z_][a-z0-9_\\-]{0,31}" title="${t("Use lowercase letters, digits, underscores or hyphens. Start with a letter or underscore.", "只能使用小写字母、数字、下划线或连字符，且须以字母或下划线开头。")}" required maxlength="32" value="${esc(config.user)}"></label>
          <label class="full">${t("Processor", "处理器")}<span class="select"><select class="field" name="cpu">${processorOptions()}</select>${icon("chevron-down")}</span></label>
        </div>
        <div class="save">${simple("save", "bookmark", t("Save as template", "保存为模板"))}</div>
      </section>
    </div>
    <aside class="card summary">
      <img class="hero" src="/server.webp" alt="${t("Illustration of a virtual GPU server", "虚拟 GPU 服务器示意图")}">
      <div class="box">
        <h2>${t("Instance summary", "实例概览")}</h2>
        <div id="summary"></div>
        <button type="submit" class="btn primary deploy">${icon("rocket")}${t("Deploy instance", "部署实例")}</button>
        <div class="disclaimer">${icon("shield-check")}${t("Simulation only · No charges", "仅供模拟 · 不会扣费")}</div>
      </div>
    </aside>
  </form>`;
}
function updateSummary() {
  softwareInfo(catalog.gpus[config.gpu]);
  const vram = config.count * catalog.gpus[config.gpu].gb;
  $("#total").textContent = t(`${vram} GB total VRAM`, `总显存 ${vram} GB`);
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
const newButton = () => button("new", "plus", t("Create instance", "创建实例"), true);
function empty(symbol, label, message, actions) {
  return `<div class="empty card">${icon(symbol)}<h2>${label}</h2><p>${message}</p>${actions}</div>`;
}
function instancesView(keys = false) {
  const intro = title(
    keys
      ? t(
          "Dedicated Ed25519 keys are generated locally for each instance.",
          "每个实例都有独立的 Ed25519 密钥对，由本机生成。",
        )
      : t("Start, stop and connect to your simulated servers.", "启动、停止或连接到模拟服务器。"),
    newButton(),
  );
  if (!instances.length)
    return (
      intro +
      empty(
        keys ? "key-round" : "server",
        keys ? t("No SSH keys yet", "暂无 SSH 密钥") : t("No instances yet", "暂无实例"),
        t(
          "Deploy an instance to get a local SSH command and key.",
          "部署实例后即可获取 SSH 连接命令和密钥。",
        ),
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
        <div class="tools">${!keys ? button("clone", "copy-plus", t("Duplicate", "复制配置"), false, c.hostname) : ""}
        ${row.running ? button("stop", "square", t("Stop", "停止"), false, c.hostname) + button("connect", "terminal", t("Connect", "连接"), true, c.hostname) : button("start", "play", t("Start", "启动"), true, c.hostname)}</div></div>
      ${keys ? `<p class="secondary">${t("Public key fingerprint", "公钥指纹")}</p><code class="fingerprint">${esc(row.fingerprint || t("Start this server to generate a key", "启动实例后即可生成密钥"))}</code>` : details(c)}
      <div class="instancefoot">
        <span>${icon("terminal")} ${esc(c.user)}@${esc(c.hostname)}</span>
        <span>${row.running ? `${row.host} · ${t("Port", "端口")} ${row.port}` : t("State saved", "状态已保存")}</span>
        <span>${t("Created", "创建于")} ${new Date(row.created).toLocaleDateString(locale)}</span>
      </div></section>`;
      })
      .join("")}</div>`
  );
}
function options() {
  return [
    { label: t("H100 training cluster", "H100 训练集群"), values: catalog.defaults },
    {
      label: t("A100 inference server", "A100 推理服务器"),
      values: { ...catalog.defaults, gpu: "a100", count: 2, vcpus: 48, ram: 256, storage: 1024 },
    },
    {
      label: t("RTX development box", "RTX 开发机"),
      values: { ...catalog.defaults, gpu: "rtx4090", count: 1, vcpus: 16, ram: 64, storage: 512 },
    },
    {
      label: t("Vera Rubin compute node", "Vera Rubin 计算节点"),
      values: { ...catalog.defaults, gpu: "rubin", image: "ubuntu24", count: 2, vcpus: 176, ram: 1024 },
    },
    {
      label: t("B100 development node", "B100 开发节点"),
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
      <img src="/${c.gpu}.webp" alt=""><span>${esc(label)}<small>${c.count} × ${catalog.gpus[c.gpu].label} · ${c.vcpus} vCPUs · ${c.ram} GB ${t("RAM", "内存")}</small></span>
      ${icon("chevron-right")}</button>
      ${i >= builtInCount ? `<button class="icon" aria-label="${t("Delete template", "删除模板")}" data-action="remove" data-id="${i - builtInCount}">${icon("trash-2")}</button>` : ""}
    </div>`,
    )
    .join("")}</div>`;
}
function render() {
  const key = page();
  document.body.classList.remove("mobile-open");
  document.title = `${pages()[key]} · Shellie`;
  $("#group").textContent = ["templates", "keys"].includes(key)
    ? t("Management", "管理")
    : t("Compute", "计算");
  $("#crumb").textContent = pages()[key];
  for (const a of document.querySelectorAll("nav a")) a.classList.toggle("active", a.hash === "#" + key);
  if (key === "create") {
    main.innerHTML = createView();
    updateSummary();
  } else if (key === "catalog") {
    main.innerHTML =
      title(
        t("Select a model to configure your instance.", "选择 GPU 型号，开始配置实例。"),
        newButton(),
      ) +
      `<section class="card">${head("gpu", t("Available accelerators", "可选 GPU"), simple("compare", "columns-2", t("Compare GPUs", "对比 GPU")))}
      <div class="catalog-controls">
        <input type="search" class="field" id="find" placeholder="${t("Search GPUs, architecture or memory", "搜索 GPU、架构或显存")}" aria-label="${t("Search GPUs", "搜索 GPU")}">
        <span class="select"><select class="field" id="order" aria-label="${t("Sort GPUs", "排序方式")}">
          <option value="default">${t("Recommended", "推荐排序")}</option><option value="memory">${t("Most VRAM", "显存从大到小")}</option><option value="rate">${t("Lowest hourly rate", "按小时价格升序")}</option>
        </select>${icon("chevron-down")}</span>
      </div>
      ${models(true)}
      <p id="no-results" hidden>${t("No GPUs match this search.", "没有找到匹配的 GPU。")}</p>
        <p class="footnote">${t("Rates are illustrative per GPU-hour. Shellie simulates the selected hardware locally.", "价格按每张 GPU 每小时计算，仅供参考。Shellie 在本机模拟所选硬件。")}</p></section>`;
  } else if (key === "templates") {
    main.innerHTML =
      title(
        t(
          "Choose a starting configuration or reuse one you saved.",
          "选用预设配置，或使用你保存的模板。",
        ),
        newButton(),
      ) +
      `<section class="card">${head("layers-3", t("Instance templates", "实例模板"))}${templateList()}</section>`;
  } else main.innerHTML = instancesView(key === "keys");
  refreshIcons();
}

function dialog(title, content, wide = false) {
  modal.classList.toggle("wide", wide);
  modal.innerHTML = `<div class="row"><h2 id="dialog-title">${title}</h2><button class="icon" data-action="close" aria-label="${t("Close", "关闭")}">${icon("x")}</button></div>${content}`;
  modal.setAttribute("aria-labelledby", "dialog-title");
  if (!modal.open) modal.showModal();
  refreshIcons();
}

function connect(row) {
  const c = row.config;
  const mcp = JSON.stringify({ mcpServers: { [c.hostname]: row.mcp } }, null, 2);
  const local = row.host === "127.0.0.1";
  dialog(
    t("Connect to ", "连接到 ") + esc(c.hostname),
    `
    <div class="connect-state">${status(true)} ${local ? t("This computer only", "仅限本机") : t("Private network enabled", "已开启内网访问")}</div>
    <div class="endpoint"><div>${t("Host IP", "主机 IP")}<b>${row.host}</b></div><div>${t("SSH port", "SSH 端口")}<b>${row.port}</b></div><div>${t("Username", "用户名")}<b>${esc(c.user)}</b></div></div>
    <h3>${t("SSH command", "SSH 命令")}</h3>
    <div class="snippet"><code id="ssh-command">${esc(row.ssh)}</code></div>
    ${button("copy", "copy", t("Copy SSH command", "复制 SSH 命令"), true, "ssh-command")}
    <h3>${t("Instance password", "实例密码")}</h3>
    <p>${t("Enter the generated password at the SSH prompt. Never use your personal password.", "请在 SSH 提示时输入自动生成的实例密码。请勿使用个人密码。")}</p>
    <div class="secret">
      <code id="password">••••••••••••••••</code>
      <button type="button" class="icon" data-action="reveal" data-id="${c.hostname}" aria-pressed="false" aria-label="${t("Show password", "显示密码")}">${icon("eye")}</button>
      <button type="button" class="icon" data-action="copy-secret" data-id="${c.hostname}" aria-label="${t("Copy password", "复制密码")}">${icon("copy")}</button>
    </div>
    <details ${local ? "" : "open"}><summary>${t("Network access", "网络访问")}</summary>
      <p>${t("To connect from another machine, enable SSH on a private IP. Access lasts until you disable it or stop the instance. Only share on a trusted network.", "要从其他电脑连接，请选择本机的内网 IP 地址并启用 SSH。请仅在可信网络中共享。关闭内网访问或停止实例后，共享即终止。")}</p>
      <div class="network"><span class="select"><select aria-label="${t("SSH network address", "SSH 网络地址")}" class="field" id="address">
        <option value="127.0.0.1">${t("This computer only", "仅限本机")}</option>
        ${networks.map(({ label, address }) => `<option value="${address}" ${address === row.host ? "selected" : ""}>${address} · ${esc(label)}</option>`).join("")}
      </select>${icon("chevron-down")}</span>
      ${button("network", "network", t("Apply", "应用"), false, c.hostname)}</div>
      <p class="secondary">${t("The web panel stays local. Changing the network closes existing LAN sessions.", "控制台仍仅限本机访问。更改网络设置会断开现有的局域网连接。")}</p>
    </details>
    <details><summary>${t("VS Code &amp; SFTP", "VS Code 与 SFTP")}</summary>
      <p>${t(
        `Open <code>/home/${esc(c.user)}</code> over SFTP using the host, port, username and password above. Files are shared with SSH and MCP.`,
        `使用上方的主机地址、端口、用户名和密码，通过 SFTP 打开 <code>/home/${esc(c.user)}</code>。文件与 SSH 和 MCP 共享。`,
      )}</p>
      <div class="snippet"><code id="sftp-command">sftp -P ${row.port} ${esc(c.user)}@${esc(row.host)}</code></div>
      ${button("copy", "copy", t("Copy SFTP command", "复制 SFTP 命令"), false, "sftp-command")}
      <h3>${t("VS Code on this Linux computer", "在本机 Linux 上使用 VS Code")}</h3>
      <p>${t("Run this in the Shellie project folder with SSHFS installed. Open the printed workspace in VS Code and use its Shellie terminal.", "安装 SSHFS 后，在 Shellie 项目目录中运行以下命令。用 VS Code 打开命令输出的工作区，并使用其中的 Shellie 终端。")}</p>
      <div class="snippet"><code id="mount-command">npm run mount -- ${esc(c.hostname)}</code></div>
      ${button("copy", "copy", t("Copy mount command", "复制挂载命令"), false, "mount-command")}
      <p class="secondary">${t("Use small UTF-8 text files. Commands in the Shellie terminal are simulated. Local IDE tasks can run on this computer.", "请使用小型 UTF-8 文本文件。Shellie 终端中的命令为模拟执行，本地 IDE 任务可能会在真实电脑上运行。")}</p>
    </details>
    <details><summary>${t("SSH host key", "SSH 主机密钥")}</summary><p>${t("Verify the Ed25519 fingerprint before accepting a new host.", "首次连接时，请先核对 Ed25519 指纹再接受主机密钥。")}</p>
      <code class="fingerprint">${esc(row.hostFingerprint)}</code></details>
    <details><summary>${t("MCP client configuration", "MCP 客户端配置")}</summary><div class="snippet"><pre id="client">${esc(mcp)}</pre></div>
      ${button("copy", "copy", t("Copy JSON", "复制 JSON"), false, "client")}</details>
    <p class="footnote">${t("This instance is simulated. Try <code>hostname</code>, <code>nproc</code> or <code>nvidia-smi -L</code>.", "这是一个模拟实例。试试 <code>hostname</code>、<code>nproc</code> 或 <code>nvidia-smi -L</code>。")}</p>`,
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
    stop ? t("Stopping instance", "正在停止实例") : t("Starting instance", "正在启动实例"),
    `<div class="loading">${icon("loader-circle")}${stop ? t("Closing SSH sessions…", "正在关闭 SSH 会话…") : t("Preparing the local model and SSH access…", "正在准备本地模型和 SSH 连接…")}</div>`,
  );
  try {
    await request(action, payload);
    if (action === "create") config = fresh();
    modal.close();
    if (action === "create" && page() !== "instances") location.hash = "instances";
    else render();
    if (!stop) connect(instances.find((row) => row.config.hostname === payload.hostname));
    else toast(t("Instance stopped. Files saved.", "实例已停止，文件已保存。"));
  } catch (error) {
    dialog(
      t(
        "Could not " + action + " instance",
        { create: "创建实例失败", start: "启动实例失败", stop: "停止实例失败" }[action],
      ),
      `<p>${errorText(error.message)}</p>${button("close", "x", t("Close", "关闭"))}`,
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
    case "language":
      changeLanguage();
      break;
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
        t("Using Shellie", "Shellie 使用指南"),
        `
      <h3>${t("1. Create a server", "1. 创建服务器")}</h3><p>${t("Choose the GPU, resources, system image and username. Each deployment uses a separate saved profile. The hourly prices are examples, and you will never be billed.", "选择 GPU、计算资源、系统镜像和用户名。每个实例的配置独立保存。小时价格仅供参考，不会产生费用。")}</p>
      <h3>${t("2. Connect locally", "2. 从本机连接")}</h3><p>${t("Under Instances, choose Connect. Run the SSH command and use the generated instance password. Under Network access, you can enable a private IP for another machine. The panel must stay running.", "在“实例”中选择“连接”，运行 SSH 命令并输入生成的实例密码。如需从其他电脑访问，可在“网络访问”中启用内网 IP。请保持控制台运行。")}</p>
      <h3>${t("3. Test your setup", "3. 验证配置")}</h3><p>${t("Try <code>nproc</code> or <code>nvidia-smi -L</code>. Shellie handles common commands directly and simulates complex ones with a model. Do not enter credentials. Simulated jobs use no real GPU. Files and machine facts are stored locally in SQLite.", "试试 <code>nproc</code> 或 <code>nvidia-smi -L</code>。Shellie 直接处理常用命令，用模型模拟复杂命令。模拟任务不占用真实 GPU。文件和机器状态保存在本地 SQLite 数据库中。请勿输入真实凭据。")}</p>
      <h3>${t("Stopping and resuming", "停止与恢复")}</h3><p>${t("Stop closes SSH sessions and retains data. Start reopens the instance. Duplicate to deploy a new configuration with a fresh filesystem.", "停止实例会关闭 SSH 会话并保留数据。点击“启动”即可恢复实例。选择“复制配置”可以部署一个文件系统独立的新实例。")}</p>`,
      );
      break;
    case "settings":
      dialog(
        t("Workspace settings", "工作区设置"),
        `<form id="settings" class="stack">
      <label class="stack">${t("Workspace name", "工作区名称")}<input name="workspace" class="field" required maxlength="24" value="${esc($("#workspace").textContent)}"></label>
      <p>${t("Workspace preferences and templates are saved in this browser. Instance data stays on the computer running the panel.", "工作区偏好设置和模板保存在当前浏览器中。实例数据保存在运行控制台的电脑上。")}</p>
      <button class="btn primary">${t("Save settings", "保存设置")}</button></form>`,
      );
      break;
    case "load":
      dialog(t("Load template", "加载模板"), templateList());
      break;
    case "save":
      if ($("#create").reportValidity())
        dialog(
          t("Save as template", "保存为模板"),
          `<form id="save" class="stack">
        <label class="stack">${t("Template name", "模板名称")}<input class="field" name="label" required maxlength="40" value="${esc(config.hostname)}"></label>
        <button class="btn primary">${t("Save template", "保存模板")}</button></form>`,
        );
      break;
    case "use":
      config = { ...options()[Number(id)].values, hostname: nextName() };
      showCreate();
      break;
    case "remove":
      dialog(
        t("Delete this template?", "要删除此模板吗？"),
        `<p>${t("Existing instances and their files will stay intact.", "已有实例及其中的文件不会受到影响。")}</p>
      ${button("delete", "trash-2", t("Delete template", "删除模板"), true, id)}`,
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
      dialog(t("Compare GPUs", "对比 GPU"), compareGPUs(), true);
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
      toast(t("Compute resources reset", "已重置计算资源"));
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
        t(`Stop ${esc(id)}?`, `要停止 ${esc(id)} 吗？`),
        `<p>${t("Any SSH connections will close. Your files and profile will be saved.", "所有 SSH 连接都将断开，文件和配置将保留。")}</p>${button("confirmStop", "square", t("Stop instance", "停止实例"), true, id)}`,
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
        dialog(
          t("Could not change SSH access", "无法更改 SSH 访问设置"),
          `<p>${errorText(error.message)}</p>`,
        );
      }
      break;
    }
    case "reveal":
    case "copy-secret": {
      const output = $("#password");
      const show = el.getAttribute("aria-pressed") !== "true";
      if (action === "reveal" && !show) {
        output.textContent = "••••••••••••••••";
        el.setAttribute("aria-pressed", "false");
        el.setAttribute("aria-label", t("Show password", "显示密码"));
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
            el.setAttribute("aria-pressed", "true");
            el.setAttribute("aria-label", t("Hide password", "隐藏密码"));
            el.innerHTML = icon("eye-off");
          }
        } catch {
          output.textContent = t(
            "Unable to copy or display. Reopen Connect and try Show password.",
            "无法复制或显示密码，请重新打开“连接”并点击“显示密码”。",
          );
        }
      }
      refreshIcons();
      break;
    }

    case "copy":
      try {
        await navigator.clipboard.writeText($("#" + id).textContent);
        el.textContent = t("Copied", "已复制");
      } catch {
        const range = document.createRange();
        range.selectNodeContents($("#" + id));
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        el.textContent = t("Selection ready to copy", "已选中，请复制");
      }
      break;
    case "retry":
      location.reload();
      break;
  }
});
// Browser validation messages otherwise follow the browser's language.
document.addEventListener(
  "invalid",
  ({ target }) => {
    if (locale !== "zh-CN" || !(target instanceof HTMLInputElement)) return;
    const message =
      target.type === "number"
        ? `请输入 ${target.min} 到 ${target.max} 之间的整数。`
        : target.title || "请填写此项。";
    target.setCustomValidity(message);
  },
  true,
);
document.addEventListener(
  "input",
  ({ target }) => {
    if (target.validity?.customError) target.setCustomValidity("");
  },
  true,
);
main.addEventListener("input", ({ target }) => {
  if (["find", "order"].includes(target.id)) return filterCatalog();
  const key = target.dataset.resource;
  if (key) {
    if (!target.validity.valid) return;
    config[key] = target.valueAsNumber;
    for (const input of main.querySelectorAll(`[data-resource="${key}"]`)) {
      input.setCustomValidity("");
      input.value = config[key];
    }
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
    toast(t("Template saved", "模板已保存"));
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
    $("#health").textContent = t("Local server online", "本地服务在线");
    document.body.classList.remove("offline");
  } catch {
    $("#health").textContent = t("Server offline", "服务离线");
    document.body.classList.add("offline");
    if (!config)
      main.innerHTML = empty(
        "server-off",
        t("Server unavailable", "服务不可用"),
        t("Start the local Shellie panel and retry.", "请启动本地 Shellie 控制台后重试。"),
        button("retry", "refresh-cw", t("Retry", "重试")),
      );
    refreshIcons();
  }
}
localizeLayout();
refresh();
setInterval(() => {
  if (!busy && !document.hidden) refresh();
}, 10000);
