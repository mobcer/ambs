import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);

function escapeHtml(str) {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function readSafe(filename) {
  const fullPath = path.join(__dirname, filename);
  try {
    return fs.readFileSync(fullPath, 'utf8');
  } catch {
    return '';
  }
}

const server = http.createServer((req, res) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  const filterCode = readSafe('ambs_filter.py');
  const actionCode = readSafe('ambs_action.py');
  const readme = readSafe('README.md');

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>ambs — Open WebUI Filter & Action Plugins</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: system-ui, -apple-system, sans-serif; background: #f8fafc; color: #0f172a; line-height: 1.5; }
    header { background: #fff; border-bottom: 1px solid #e2e8f0; padding: 16px 24px; display: flex; justify-content: space-between; align-items: center; }
    header h1 { margin: 0; font-size: 18px; font-weight: 700; }
    header span { font-size: 13px; color: #64748b; }
    main { max-width: 1120px; margin: 24px auto; padding: 0 24px 48px; display: grid; gap: 24px; }
    section { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; overflow: hidden; }
    .head { padding: 14px 18px; border-bottom: 1px solid #e2e8f0; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .head h2 { margin: 0; font-size: 15px; font-weight: 600; }
    .head p { margin: 2px 0 0; font-size: 12px; color: #64748b; }
    button { background: #0f172a; color: #fff; border: 0; border-radius: 6px; padding: 7px 14px; font-size: 12px; font-weight: 500; cursor: pointer; white-space: nowrap; }
    button:hover { background: #1e293b; }
    pre { margin: 0; padding: 16px 18px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 12px; overflow-x: auto; max-height: 420px; background: #fcfcfd; color: #1e293b; }
  </style>
</head>
<body>
  <header>
    <h1>ambs</h1>
    <span>Open WebUI v0.14.0 Plugins (Filter + Action)</span>
  </header>
  <main>
    <section>
      <div class="head">
        <div>
          <h2>1. ambs_filter.py (Filter)</h2>
          <p>Paste into Admin Panel &rarr; Functions as a Filter and toggle Global ON.</p>
        </div>
        <button type="button" onclick="copyBlock('filter-code', this)">Copy ambs_filter.py</button>
      </div>
      <pre id="filter-code">${escapeHtml(filterCode)}</pre>
    </section>

    <section>
      <div class="head">
        <div>
          <h2>2. ambs_action.py (Action)</h2>
          <p>Paste into Admin Panel &rarr; Functions as AMBS, enable Global, and set Judge URL + API Key in Valves.</p>
        </div>
        <button type="button" onclick="copyBlock('action-code', this)">Copy ambs_action.py</button>
      </div>
      <pre id="action-code">${escapeHtml(actionCode)}</pre>
    </section>

    <section>
      <div class="head">
        <div>
          <h2>README.md (v1.1 Specification)</h2>
          <p>Project architecture, scoring formulas, and Valves reference.</p>
        </div>
        <button type="button" onclick="copyBlock('readme-doc', this)">Copy README.md</button>
      </div>
      <pre id="readme-doc">${escapeHtml(readme)}</pre>
    </section>
  </main>
  <script>
    async function copyBlock(id, btn) {
      const text = document.getElementById(id).textContent || '';
      await navigator.clipboard.writeText(text);
      const prev = btn.textContent;
      btn.textContent = 'Copied';
      setTimeout(() => { btn.textContent = prev; }, 1500);
    }
  </script>
</body>
</html>`;

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`ambs plugin viewer listening on http://0.0.0.0:${PORT}`);
});
