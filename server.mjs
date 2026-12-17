import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const PORT = Number(process.env.PORT || 3000);
const ROOT = process.cwd();

const server = http.createServer((req, res) => {
  const url = (req.url || "/").split("?")[0];

  if (url === "/api/health") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ ok: true, service: "ambs" }));
    return;
  }

  const files = ["ambs_filter.py", "ambs_action.py", "README.md"].filter((f) =>
    fs.existsSync(path.join(ROOT, f))
  );

  const listItems = files
    .map(
      (f) =>
        `<li style="margin:6px 0;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;color:#cbd5e1;">${f}</li>`
    )
    .join("");

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>AMBS — Avars Model Benchmarking System</title>
</head>
<body style="margin:0;padding:32px 16px;background:#0f172a;color:#f1f5f9;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;">
  <main style="max-width:640px;margin:0 auto;background:#141821;border:1px solid rgba(148,163,184,0.22);border-radius:12px;padding:20px 24px;">
    <h1 style="margin:0 0 8px;font-size:20px;color:#f8fafc;">AMBS — Avars Model Benchmarking System</h1>
    <p style="margin:0 0 16px;font-size:14px;line-height:1.5;color:#cbd5e1;">
      Open WebUI plugin suite for scoring response quality, workload-adjusted speed, and conciseness.
    </p>
    <div style="font-size:13px;color:#94a3b8;margin-bottom:8px;">Active Open WebUI plugin files in workspace:</div>
    <ul style="margin:0;padding-left:20px;">${listItems}</ul>
  </main>
</body>
</html>`;

  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
  res.end(html);
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`AMBS workspace server listening on http://0.0.0.0:${PORT}`);
});
