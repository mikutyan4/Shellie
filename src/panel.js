import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { z } from "zod";
import { Instances, PanelError, catalog, privateAddresses } from "./instances.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const assets = new Map([
  ["/", ["panel/index.html", "text/html; charset=utf-8"]],
  ["/main.js", ["panel/main.js", "text/javascript; charset=utf-8"]],
  ["/style.css", ["panel/style.css", "text/css; charset=utf-8"]],
  ["/logo.svg", ["panel/logo.svg", "image/svg+xml"]],
  ["/icons.js", ["node_modules/lucide/dist/umd/lucide.min.js", "text/javascript"]],
  [
    "/inter.woff2",
    ["node_modules/@fontsource-variable/inter/files/inter-latin-wght-normal.woff2", "font/woff2"],
  ],
]);
for (const image of ["server", ...Object.keys(catalog.gpus)]) {
  assets.set(`/${image}.webp`, [`panel/assets/${image}.webp`, "image/webp"]);
}

async function body(req) {
  let value = "";
  req.setEncoding("utf8");
  for await (const chunk of req) {
    value += chunk;
    if (value.length > 4096) throw new PanelError("Configuration too large.");
  }
  return JSON.parse(value);
}

export async function servePanel({ dataDir, port = 4173, agent } = {}) {
  const instances = new Instances(join(resolve(dataDir || join(root, ".shellie")), "instances"), agent);
  const server = createServer(async (req, res) => {
    const send = (code, data) => {
      res.writeHead(code, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    const host = req.headers.host;
    if (
      ![`127.0.0.1:${server.address().port}`, `localhost:${server.address().port}`].includes(host) ||
      (req.headers.origin && req.headers.origin !== "http://" + host)
    )
      return send(403, { error: "Local access only." });
    try {
      const asset = assets.get(req.url);
      if (req.method === "GET" && asset) {
        const content = readFileSync(join(root, asset[0]));
        res.writeHead(200, { "Content-Type": asset[1] });
        return res.end(content);
      }
      if (req.method === "GET" && req.url === "/api/state") {
        return send(200, { catalog, networks: privateAddresses(), instances: instances.list() });
      }
      const action = /^\/api\/(create|start|stop|credential|network)$/.exec(req.url)?.[1];
      if (req.method === "POST" && action) {
        if (
          req.headers["content-type"] !== "application/json" ||
          req.headers.origin !== "http://" + host
        ) {
          return send(403, { error: "Use the local console to change instances." });
        }
        const input = await body(req);
        if (action === "credential") return send(200, instances.credential(input));
        const rows = await instances.change(action, input);
        return send(200, { instances: rows });
      }
      send(404, { error: "Not found." });
    } catch (error) {
      if (error instanceof z.ZodError || error instanceof SyntaxError)
        return send(400, { error: "Check your instance settings." });
      if (error instanceof PanelError) return send(409, { error: error.message });
      console.error(error);
      send(500, { error: "Could not complete the operation. Check the panel log." });
    }
  });
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  await instances.restore();
  return {
    url: "http://127.0.0.1:" + server.address().port,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      await instances.close();
    },
  };
}

if (import.meta.main) {
  const panel = await servePanel({
    dataDir: process.env.SHELLIE_DATA,
    port: Number(process.env.SHELLIE_PANEL_PORT || 4173),
  });
  console.log("Shellie console available at", panel.url);
  process.once("SIGINT", panel.close);
  process.once("SIGTERM", panel.close);
}
