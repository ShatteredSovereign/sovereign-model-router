/**
 * HTML shell for the loopback UI tabs.
 *
 * @packageDocumentation
 */
import { PACKAGE_NAME, PACKAGE_VERSION } from "../constants.js";
import { escapeHtml } from "./text.js";

const CONSULT_NOTE =
  "Custom self-hosted or local adapters are available via consultation at inquiries@infinitesystems.org.";

function providerFields(): string {
  const labels: ReadonlyArray<readonly [string, string]> = [
    ["openai", "OpenAI"],
    ["anthropic", "Anthropic"],
    ["gemini", "Google Gemini"],
    ["xai", "xAI"],
  ];
  return labels.map(([id, label]) => (
    `<label for="key-${id}">${label}</label>`
    + `<input id="key-${id}" type="password" autocomplete="off" spellcheck="false">`
    + `<div class="note">Stored key: <span id="mask-${id}">not configured</span></div>`
  )).join("");
}

function byokTab(): string {
  return `<section id="byok" class="tab active">
      <div class="card">
        <h2>BYOK Provider Configuration</h2>
        <p class="note">API keys stay on this machine. The UI never echoes or logs raw keys.</p>
        ${providerFields()}
        <p><button type="button" class="primary" id="save-keys">Save keys</button></p>
        <p class="note">${CONSULT_NOTE}</p>
      </div>
    </section>`;
}

function policyTab(): string {
  return `<section id="policy" class="tab">
      <div class="card">
        <h2>Routing Policy &amp; Budget Guard</h2>
        <div class="row">
          <div><label for="session-cap">Session cap (cents)</label><input id="session-cap" type="number" min="0"></div>
          <div><label for="daily-cap">Daily cap (cents)</label><input id="daily-cap" type="number" min="0"></div>
        </div>
        <label for="tier-budgets">Tier budgets cents (T0,T1,T2,T3)</label>
        <input id="tier-budgets" type="text">
        <div class="row">
          <div><label for="breaker-threshold">Circuit breaker threshold</label><input id="breaker-threshold" type="number" min="1"></div>
          <div><label for="breaker-cooldown">Cooldown (ms)</label><input id="breaker-cooldown" type="number" min="0"></div>
        </div>
        <p class="note">Circuit breaker: <span id="breaker-status">idle</span></p>
        <p class="note">Cost ledger: <span id="ledger-summary">0 calls, 0 cents</span></p>
        <p><button type="button" class="primary" id="save-policy">Save policy</button></p>
      </div>
    </section>`;
}

function licenseTab(): string {
  return `<section id="license" class="tab">
      <div class="card" id="license-updates">
        <h2>License &amp; Updates</h2>
        <p class="note">Offline Ed25519 SOV1 activation. This panel never phones home and never prints the raw key or email.</p>
        <div id="license-status">
          <div>Status: <span id="license-status-label">Community / Free</span></div>
          <div>Tier: <span id="license-tier">Community / Free</span></div>
          <div>Seats: <span id="license-seats">none</span></div>
          <div>Updates until: <span id="license-updates-until">none</span></div>
          <div>License type: <span id="license-type">community</span></div>
          <p class="note" id="license-notice">This app never phones home. After the update window, the perpetual offline fallback stays active.</p>
        </div>
        <form id="license-activate-form">
          <label for="license-key">SOV1 license key</label>
          <input id="license-key" name="licenseKey" type="password" autocomplete="off" maxlength="4096">
          <p>
            <button type="submit" class="primary" id="activate-license">Activate Offline</button>
            <button type="button" id="license-deactivate">Clear activation</button>
          </p>
        </form>
        <p class="note" id="license-error" hidden></p>
        <p class="note" id="license-out">Paste a SOV1 key and click Activate Offline. Verification stays on this computer.</p>
        <p><button type="button" id="check-updates">Check for Updates / What's New</button></p>
        <pre id="updates-delta"></pre>
        <p><button type="button" id="shutdown">Shut down UI</button> <span id="shutdown-status" class="note"></span></p>
      </div>
    </section>`;
}

function uiHead(csrf: string): string {
  return `<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="csrf-token" content="${csrf}">
  <title>${PACKAGE_NAME} UI</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="/app.css">
</head>`;
}

function uiHeader(): string {
  return `<header>
    <h1>${PACKAGE_NAME} <span class="muted">v${PACKAGE_VERSION}</span></h1>
    <nav>
      <button type="button" data-tab="byok" class="active">BYOK Providers</button>
      <button type="button" data-tab="policy">Routing &amp; Budget</button>
      <button type="button" data-tab="license">License &amp; Updates</button>
    </nav>
  </header>`;
}

/** Renders the authenticated UI document. CSRF token is embedded; API keys are not. */
export function renderUiHtml(csrfToken: string): string {
  const csrf = escapeHtml(csrfToken);
  return `<!doctype html>
<html lang="en">
${uiHead(csrf)}
<body>
  ${uiHeader()}
  <main>
    ${byokTab()}
    ${policyTab()}
    ${licenseTab()}
  </main>
  <script src="/app.js"></script>
</body>
</html>
`;
}

/** Unauthenticated landing when the session token is missing. */
export function renderAuthRequiredHtml(): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Auth required</title></head>
<body><p>Open the URL printed by <code>smr ui</code>. A per-session token is required.</p></body></html>`;
}

/** Local UI stylesheet. */
export const UI_STYLES = `
:root { color-scheme: light dark; --bg:#0f1419; --card:#1a222c; --text:#e8eef4; --muted:#9aa8b5; --accent:#3d8bfd; --line:#2a3644; }
* { box-sizing: border-box; }
body { margin:0; font:15px/1.45 system-ui,sans-serif; background:var(--bg); color:var(--text); }
header { padding:16px 20px; border-bottom:1px solid var(--line); display:flex; justify-content:space-between; gap:12px; align-items:center; }
h1 { font-size:18px; margin:0; }
nav { display:flex; gap:8px; flex-wrap:wrap; }
nav button, button { background:var(--card); color:var(--text); border:1px solid var(--line); border-radius:8px; padding:8px 12px; cursor:pointer; }
nav button.active, button.primary { background:var(--accent); border-color:var(--accent); color:#fff; }
main { padding:20px; max-width:920px; }
section.tab { display:none; }
section.tab.active { display:block; }
.card { background:var(--card); border:1px solid var(--line); border-radius:12px; padding:16px; margin:0 0 16px; }
label { display:block; margin:10px 0 4px; color:var(--muted); }
input { width:100%; padding:8px 10px; border-radius:8px; border:1px solid var(--line); background:#0c1116; color:var(--text); }
.row { display:grid; grid-template-columns:1fr 1fr; gap:12px; }
.muted { color:var(--muted); }
.note { font-size:13px; color:var(--muted); }
.err { color:#ff8a8a; }
pre { white-space:pre-wrap; background:#0c1116; padding:12px; border-radius:8px; }
pre:empty { display:none; padding:0; }
@media (max-width: 640px) {
  header { flex-direction:column; align-items:flex-start; }
  .row { grid-template-columns:1fr; }
  main { padding:12px; }
}
`;

/** Browser script for the loopback UI. Uses same-origin fetch with CSRF headers. */
export const UI_CLIENT_SCRIPT = `
const csrf = document.querySelector('meta[name="csrf-token"]').content;
const tabs = document.querySelectorAll("nav button");
const panels = document.querySelectorAll("section.tab");
function show(id) {
  tabs.forEach((b) => b.classList.toggle("active", b.dataset.tab === id));
  panels.forEach((p) => p.classList.toggle("active", p.id === id));
}
tabs.forEach((b) => b.addEventListener("click", () => show(b.dataset.tab)));
async function api(path, opts) {
  const headers = { "x-csrf-token": csrf, ...(opts && opts.body ? { "content-type": "application/json" } : {}) };
  const res = await fetch(path, { credentials: "same-origin", ...opts, headers: { ...headers, ...(opts && opts.headers) } });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}
function setText(id, value) { const el = document.getElementById(id); if (el) el.textContent = value; }
async function refresh() {
  const state = await api("/api/state");
  for (const p of ["openai", "anthropic", "gemini", "xai"]) {
    const rec = state.providers[p] || { configured: false, maskedKey: "" };
    const input = document.getElementById("key-" + p);
    if (input) { input.value = ""; input.placeholder = rec.configured ? rec.maskedKey : "Paste API key"; }
    setText("mask-" + p, rec.configured ? rec.maskedKey : "not configured");
  }
  document.getElementById("session-cap").value = state.policy.sessionCapCents;
  document.getElementById("daily-cap").value = state.policy.dailyCapCents;
  document.getElementById("tier-budgets").value = state.policy.tierBudgetsCents.join(",");
  document.getElementById("breaker-threshold").value = state.policy.failureThreshold;
  document.getElementById("breaker-cooldown").value = state.policy.cooldownMs;
  setText("breaker-status", "threshold " + state.policy.failureThreshold + ", cooldown " + state.policy.cooldownMs + "ms");
  setText("ledger-summary", state.ledger.callCount + " calls, " + state.ledger.totalCostCents + " cents");
  const lic = await api("/api/license");
  renderLicense(lic);
}
function licenseLabel(lic) {
  if (lic.status === "tampered") return "Tampered activation record";
  if (lic.status === "perpetual-fallback") return "Activated " + (lic.tier || "") + " (perpetual fallback)";
  if (lic.activated === true) return "Activated " + (lic.tier || "");
  return "Community / Free";
}
function renderLicense(lic) {
  setText("license-status-label", licenseLabel(lic));
  setText("license-tier", lic.activated === true ? (lic.tier || "licensed") : "Community / Free");
  setText("license-seats", lic.seats == null ? "none" : String(lic.seats));
  setText("license-updates-until", lic.updatesUntil == null ? "none" : String(lic.updatesUntil));
  setText("license-type", lic.licenseType || "community");
  setText("license-notice", lic.notice || "This app never phones home. After the update window, the perpetual offline fallback stays active.");
}
function showLicenseMessage(text, isErr) {
  const err = document.getElementById("license-error");
  const out = document.getElementById("license-out");
  if (err) { err.hidden = !isErr; err.textContent = isErr ? text : ""; err.className = isErr ? "note err" : "note"; }
  if (out && !isErr) out.textContent = text;
}
document.getElementById("save-keys").addEventListener("click", async () => {
  const body = {};
  for (const p of ["openai", "anthropic", "gemini", "xai"]) body[p] = document.getElementById("key-" + p).value;
  await api("/api/providers", { method: "POST", body: JSON.stringify(body) });
  await refresh();
});
document.getElementById("save-policy").addEventListener("click", async () => {
  const budgets = document.getElementById("tier-budgets").value.split(",").map((n) => Number(n.trim()));
  await api("/api/policy", { method: "POST", body: JSON.stringify({
    sessionCapCents: Number(document.getElementById("session-cap").value),
    dailyCapCents: Number(document.getElementById("daily-cap").value),
    tierBudgetsCents: budgets,
    failureThreshold: Number(document.getElementById("breaker-threshold").value),
    cooldownMs: Number(document.getElementById("breaker-cooldown").value),
  })});
  await refresh();
});
document.getElementById("license-activate-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  try {
    const lic = await api("/api/license", { method: "POST", body: JSON.stringify({ licenseKey: document.getElementById("license-key").value }) });
    document.getElementById("license-key").value = "";
    renderLicense(lic);
    showLicenseMessage("License activated.", false);
  } catch (err) {
    showLicenseMessage(String(err && err.message ? err.message : "License activation failed."), true);
  }
});
document.getElementById("license-deactivate").addEventListener("click", async () => {
  try {
    const lic = await api("/api/license", { method: "DELETE", body: "{}" });
    renderLicense(lic);
    showLicenseMessage("Activation cleared. This install is back on Community / Free.", false);
  } catch (err) {
    showLicenseMessage(String(err && err.message ? err.message : "Could not clear activation."), true);
  }
});
document.getElementById("check-updates").addEventListener("click", async () => {
  const data = await api("/api/updates/check", { method: "POST", body: "{}" });
  setText("updates-delta", data.text || JSON.stringify(data, null, 2));
});
document.getElementById("shutdown").addEventListener("click", async () => {
  await api("/api/shutdown", { method: "POST", body: "{}" });
  setText("shutdown-status", "UI server stopped.");
});
refresh().catch((err) => showLicenseMessage(String(err), true));
`;

