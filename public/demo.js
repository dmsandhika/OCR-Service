import {
  TYPE_LABELS, describeFields, confidenceLevel, errorMessage, buildSnippets,
  authMessage, formatDate, quotaRows, maskedKey,
} from "/demo-logic.js";

const $ = (id) => document.getElementById(id);
const MAX_DIMENSION = 2600;

const state = { config: null, file: null, result: null, type: "", captchaToken: null, widgetId: null };

// Build DOM with textContent only: nothing from the server or the OCR text is ever parsed as HTML.
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  for (const child of children) node.append(child);
  return node;
}

function show(which) {
  for (const name of ["idle", "loading", "error", "result"]) $(`state-${name}`).hidden = name !== which;
}

// ---------------------------------------------------------------- setup

async function init() {
  const res = await fetch("/demo/config");
  state.config = await res.json();
  const { config } = state;

  const select = $("doc-type");
  for (const value of ["ktp", "ic", "passport", "struk", ""]) {
    if (value === "" || config.types.includes(value)) {
      select.append(el("option", { value, textContent: TYPE_LABELS[value] }));
    }
  }

  $("size-hint").textContent = `PNG, JPEG, WEBP · maks. ${config.maxFileMB} MB`;
  $("limit-note").textContent = `Demo dibatasi ${config.ipPerHour} scan per jam per pengunjung.`;
  $("q-hourly").textContent = config.quota.hourly ?? "∞";
  $("q-daily").textContent = config.quota.daily ?? "∞";
  $("q-monthly").textContent = (config.quota.monthly ?? "∞").toLocaleString?.("id-ID") ?? config.quota.monthly;
  for (const id of ["repo-link", "repo-link-foot"]) $(id).href = config.repoUrl;
  $("contact-link").href = config.contactUrl;

  setupSnippets();
  if (config.turnstileSiteKey) loadTurnstile(config.turnstileSiteKey);
  updateButton();
  if (config.selfService) await initAccount();
}

function loadTurnstile(siteKey) {
  const script = el("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit", async: true });
  script.onload = () => {
    state.widgetId = window.turnstile.render("#captcha", {
      sitekey: siteKey,
      callback: (token) => { state.captchaToken = token; updateButton(); },
      "expired-callback": () => { state.captchaToken = null; updateButton(); },
    });
  };
  document.head.append(script);
}

// ---------------------------------------------------------------- file handling

function updateButton() {
  const needsCaptcha = Boolean(state.config?.turnstileSiteKey);
  // Face photos on ID documents are biometric data: scanning needs explicit consent.
  $("scan-btn").disabled = !state.file || !$("consent").checked || (needsCaptcha && !state.captchaToken);
}
$("consent").addEventListener("change", updateButton);

function pickFile(file) {
  if (!file) return;
  if (!/^image\/(png|jpe?g|webp|bmp|tiff)$/.test(file.type)) {
    return fail("File harus berupa gambar (PNG, JPEG, WEBP, BMP, atau TIFF).");
  }
  state.file = file;
  const preview = $("preview");
  if (preview.src) URL.revokeObjectURL(preview.src);
  preview.src = URL.createObjectURL(file);
  preview.hidden = false;
  $("drop-hint").hidden = true;
  show("idle");
  updateButton();
}

// Phone photos are often 5–12 MB. Downscaling in the browser keeps uploads fast and under the
// server's size limit, and text stays legible at this size.
async function prepareImage(file) {
  const limit = state.config.maxFileMB * 1024 * 1024;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size <= limit * 0.8) return file;

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.92));
    return blob && blob.size < file.size ? new File([blob], "scan.jpg", { type: "image/jpeg" }) : file;
  } catch {
    return file; // unsupported in this browser (e.g. TIFF): let the server decide
  }
}

const drop = $("drop");
const input = $("file-input");
drop.addEventListener("click", () => input.click());
drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
input.addEventListener("change", () => pickFile(input.files[0]));
for (const name of ["dragenter", "dragover"]) drop.addEventListener(name, (e) => { e.preventDefault(); drop.classList.add("over"); });
for (const name of ["dragleave", "drop"]) drop.addEventListener(name, (e) => { e.preventDefault(); drop.classList.remove("over"); });
drop.addEventListener("drop", (e) => pickFile(e.dataTransfer.files[0]));
document.addEventListener("paste", (e) => {
  const file = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith("image/"));
  if (file) pickFile(file);
});

// ---------------------------------------------------------------- scanning

function fail(message) {
  $("error-text").textContent = message;
  show("error");
}

$("scan-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.file) return;

  show("loading");
  $("scan-btn").disabled = true;
  const started = performance.now();

  try {
    const file = await prepareImage(state.file);
    if (file.size > state.config.maxFileMB * 1024 * 1024) {
      return fail(`Gambar terlalu besar (maks. ${state.config.maxFileMB} MB).`);
    }

    const body = new FormData();
    body.append("file", file, file.name || "scan.jpg");
    const type = $("doc-type").value;
    if (type) body.append("type", type);
    if (state.captchaToken) body.append("cf-turnstile-response", state.captchaToken);

    const res = await fetch("/demo/scan", { method: "POST", body });
    const data = await res.json().catch(() => null);

    if (!res.ok) return fail(errorMessage(res.status, data, Number(res.headers.get("Retry-After")) || 0));

    state.result = data;
    state.type = type;
    renderResult(data, (performance.now() - started) / 1000);
  } catch {
    fail(errorMessage(0));
  } finally {
    if (state.widgetId !== null && window.turnstile) {
      window.turnstile.reset(state.widgetId); // each scan needs a fresh token
      state.captchaToken = null;
    }
    updateButton();
  }
});

// ---------------------------------------------------------------- results

function renderResult(data, seconds) {
  const badge = $("confidence");
  const level = confidenceLevel(data.confidence);
  badge.className = `badge ${level}`;
  badge.textContent = `Keyakinan ${Math.round(data.confidence)}%`;
  $("timing").textContent = `${seconds.toFixed(1)} detik`;
  $("low-note").hidden = level !== "low";
  $("tab-text").textContent = data.text || "(tidak ada teks terbaca)";
  $("tab-json").textContent = JSON.stringify(data, null, 2);
  renderFields();
  selectTab("fields");
  show("result");
}

function renderFields() {
  const container = $("tab-fields");
  container.replaceChildren();
  const rows = state.type ? describeFields(state.type, state.result.fields, { mask: $("mask").checked }) : [];

  if (!state.type) {
    container.append(el("p", { className: "empty", textContent: "Mode teks umum: lihat tab “Teks mentah”. Pilih jenis dokumen untuk mendapatkan data terstruktur." }));
    return;
  }
  if (!rows.length) {
    container.append(el("p", { className: "empty", textContent: "Tidak ada field yang berhasil dibaca. Lihat “Teks mentah” untuk melihat apa yang terbaca." }));
    return;
  }

  const list = el("dl", { className: "fields" });
  for (const row of rows) {
    const dd = el("dd", { textContent: row.value });
    if (row.note) dd.append(el("span", { className: "tag", textContent: row.note }));
    list.append(el("dt", { textContent: row.label }), dd);
  }
  container.append(list);
}

function selectTab(name) {
  for (const tab of document.querySelectorAll("[data-tab]")) tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
  for (const id of ["fields", "text", "json"]) $(`tab-${id}`).hidden = id !== name;
}

for (const tab of document.querySelectorAll("[data-tab]")) tab.addEventListener("click", () => selectTab(tab.dataset.tab));
$("mask").addEventListener("change", () => state.result && renderFields());

async function copy(text, button) {
  try {
    await navigator.clipboard.writeText(text);
    const original = button.textContent;
    button.textContent = "Tersalin ✓";
    setTimeout(() => { button.textContent = original; }, 1500);
  } catch {
    // clipboard unavailable (insecure context): the text is selectable on the page anyway
  }
}
$("copy-json").addEventListener("click", (e) => state.result && copy(JSON.stringify(state.result, null, 2), e.currentTarget));

// ---------------------------------------------------------------- code snippets

function setupSnippets() {
  const snippets = buildSnippets(location.origin);
  const show = (name) => {
    $("snippet").textContent = snippets[name];
    for (const tab of document.querySelectorAll("[data-snippet]")) {
      tab.setAttribute("aria-selected", String(tab.dataset.snippet === name));
    }
  };
  for (const tab of document.querySelectorAll("[data-snippet]")) tab.addEventListener("click", () => show(tab.dataset.snippet));
  $("copy-snippet").addEventListener("click", (e) => copy($("snippet").textContent, e.currentTarget));
  show("local");
}

// ---------------------------------------------------------------- account / API keys

async function api(method, url) {
  const res = await fetch(url, { method });
  const data = await res.json().catch(() => null);
  return { res, data };
}

function keyError(message) {
  const box = $("key-error");
  box.textContent = message || "";
  box.hidden = !message;
}

async function initAccount() {
  $("akun").hidden = false;
  $("nav-akun").hidden = false;
  const contact = $("contact-link");
  contact.textContent = "Buat API key gratis";
  contact.href = "#akun";
  contact.removeAttribute("rel");

  const { data: me } = await api("GET", "/account/me");
  const reason = new URLSearchParams(location.search).get("auth");
  if (reason) {
    const message = authMessage(reason, me?.minAccountAgeDays);
    if (message) { $("auth-notice").textContent = message; $("auth-notice").hidden = false; }
    history.replaceState(null, "", location.pathname + location.hash); // do not keep ?auth= around
  }
  renderAccount(me);
}

function renderAccount(me) {
  const loggedIn = Boolean(me?.loggedIn);
  $("akun-out").hidden = loggedIn;
  $("akun-in").hidden = !loggedIn;
  if (!loggedIn) { $("min-age").textContent = me?.minAccountAgeDays ?? 7; return; }

  $("akun-login").textContent = `@${me.login}`;
  $("key-none").hidden = me.hasKey;
  $("key-have").hidden = !me.hasKey;
  if (!me.hasKey) return;

  const info = $("key-info");
  info.replaceChildren();
  const rows = [
    { label: "Key aktif", value: maskedKey(me.keyPrefix) },
    { label: "Dibuat", value: formatDate(me.keyCreatedAt) },
    ...quotaRows(me.quota),
  ];
  for (const row of rows) info.append(el("dt", { textContent: row.label }), el("dd", { textContent: row.value }));
}

async function refreshAccount() {
  const { data } = await api("GET", "/account/me");
  renderAccount(data);
}

async function issueKey(isRotation) {
  if (isRotation && !confirm("Key lama akan langsung berhenti berlaku. Lanjutkan?")) return;
  keyError("");
  const { res, data } = await api("POST", "/account/key");
  if (!res.ok) return keyError(errorMessage(res.status, data, Number(res.headers.get("Retry-After")) || 0));

  $("key-value").textContent = data.key; // the only time the plaintext exists in the browser
  $("key-new").hidden = false;
  await refreshAccount();
}

$("key-create").addEventListener("click", () => issueKey(false));
$("key-rotate").addEventListener("click", () => issueKey(true));
$("key-copy").addEventListener("click", (e) => copy($("key-value").textContent, e.currentTarget));
$("key-revoke").addEventListener("click", async () => {
  if (!confirm("Cabut key ini? Aplikasi yang memakainya akan berhenti berfungsi.")) return;
  keyError("");
  const { res, data } = await api("DELETE", "/account/key");
  if (!res.ok) return keyError(errorMessage(res.status, data));
  $("key-new").hidden = true;
  $("key-value").textContent = "";
  await refreshAccount();
});
$("account-delete").addEventListener("click", async () => {
  if (!confirm("Hapus akunmu? Data akun dan API key akan dihapus permanen, dan aplikasi yang memakai key itu akan berhenti berfungsi.")) return;
  keyError("");
  const { res, data } = await api("DELETE", "/account");
  if (!res.ok) return keyError(errorMessage(res.status, data));
  $("key-new").hidden = true;
  $("key-value").textContent = "";
  await refreshAccount();
});
$("logout").addEventListener("click", async () => {
  await api("POST", "/auth/logout");
  $("key-new").hidden = true;
  $("key-value").textContent = "";
  await refreshAccount();
});

init().catch(() => fail("Gagal memuat konfigurasi demo. Muat ulang halaman."));
