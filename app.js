"use strict";

const STATUSES = ["Found", "Ready to apply", "Applied", "Interview", "Offer", "Rejected", "Skipped", "Needs attention"];
const LEVELS = ["none", "basic", "conversational", "business", "native"];
const API = "https://api.github.com";
const APP_LABEL = {
  dry_run_ok: "Form filled (dry run)", submitted: "Submitted", needs_answers: "Needs answers",
  manual: "Apply yourself", needs_attention: "Check form", error: "Apply error",
};

const state = {
  token: localStorage.getItem("jh_token") || "",
  repo: localStorage.getItem("jh_repo") || "muhammad-farhan-bakht/job-hunter",
  jobs: [],
  status: {}, statusSha: null,
  settings: null, settingsSha: null,
  runs: [],
  tailored: {},
  applications: {},
  requests: { tailor: {}, apply: {} },
  current: null,
};

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ------------------------------------------------------------ GitHub API

async function gh(path, opts = {}) {
  const res = await fetch(`${API}${path}`, {
    cache: "no-store",
    ...opts,
    headers: {
      Authorization: `Bearer ${state.token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      Accept: "application/vnd.github+json",
      ...(opts.headers || {}),
    },
  });
  if (!res.ok) {
    const err = new Error(`${res.status} ${res.statusText}`);
    err.status = res.status;
    throw err;
  }
  return res;
}

async function readRaw(path) {
  const res = await gh(`/repos/${state.repo}/contents/${path}?t=${Date.now()}`, { headers: { Accept: "application/vnd.github.raw+json" } });
  return res.json();
}

async function readWithSha(path) {
  const res = await gh(`/repos/${state.repo}/contents/${path}?t=${Date.now()}`);
  const meta = await res.json();
  const bytes = Uint8Array.from(atob(meta.content.replace(/\n/g, "")), (c) => c.charCodeAt(0));
  return { value: JSON.parse(new TextDecoder().decode(bytes)), sha: meta.sha };
}

function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  bytes.forEach((b) => { bin += String.fromCharCode(b); });
  return btoa(bin);
}

async function writeJson(path, value, sha, message) {
  const res = await gh(`/repos/${state.repo}/contents/${path}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, content: toBase64(JSON.stringify(value, null, 1) + "\n"), sha }),
  });
  return (await res.json()).content.sha;
}

// ------------------------------------------------------------ loading

async function loadAll() {
  $("#loading").hidden = false;
  const [jobs, status, settings, runs, tailored, applications, requests] = await Promise.all([
    readRaw("data/jobs.json"),
    readWithSha("data/status.json"),
    readWithSha("config/settings.json"),
    readRaw("data/run-log.json").catch(() => []),
    readRaw("data/tailored.json").catch(() => ({})),
    readRaw("data/applications.json").catch(() => ({})),
    readRaw("data/requests.json").catch(() => ({})),
  ]);
  state.requests = { tailor: {}, apply: {}, ...(requests || {}) };
  state.applications = applications || {};
  state.tailored = tailored || {};
  state.jobs = jobs;
  state.status = status.value; state.statusSha = status.sha;
  state.settings = settings.value; state.settingsSha = settings.sha;
  state.runs = runs;
  $("#loading").hidden = true;
}

const AUTO_ATS = ["greenhouse", "lever", "ashby", "workable"];
const appOf = (j) => state.applications[j.id] ||
  (statusOf(j) === "Ready to apply" && !AUTO_ATS.includes(j.ats)
    ? { result: "manual", reason: "This job isn't on Greenhouse, Lever, Ashby or Workable, so the bot can't fill its form. Download the tailored resume and cover letter above, then open the Apply page and apply yourself. Afterwards set the status to Applied.", form_url: j.apply_url || j.url }
    : null);
const statusOf = (j) => state.status[j.id]?.status || j.auto_status || "Found";
const isFlutter = (j) => (j.flags || []).includes("flutter");

// ------------------------------------------------------------ views

function showTab(name) {
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("active", b.dataset.tab === name));
  document.querySelectorAll(".view").forEach((v) => { v.hidden = v.id !== `view-${name}`; });
  location.hash = name;
  ({ jobs: renderJobs, ready: renderReady, stats: renderStats, settings: renderSettings })[name]();
}

function card(j) {
  const s = statusOf(j);
  const reason = s === "Skipped" && j.skip_reason ? `<span class="reason">${esc(j.skip_reason)}</span>` : "";
  const tags = [
    j.region_label && `<span class="tag region-${esc(j.region)}">${esc(j.region_label)}</span>`,
    isFlutter(j) && `<span class="tag flutter">Flutter</span>`,
    (j.flags || []).includes("multi_stack") && `<span class="tag">Mobile, several stacks</span>`,
    state.tailored[j.id] && `<span class="tag ready">Resume ready</span>`,
    appOf(j) && `<span class="tag app-${esc(appOf(j).result)}">${esc(APP_LABEL[appOf(j).result] || appOf(j).result)}</span>`,
    j.salary && `<span class="tag">${esc(j.salary)}</span>`,
    !j.open && `<span class="tag closed">No longer listed</span>`,
  ].filter(Boolean).join("");
  return `<article class="job" data-id="${esc(j.id)}" tabindex="0">
    <div class="job-main">
      <h3>${esc(j.title)}</h3>
      <p class="muted">${esc(j.company)} · ${esc(j.location || "")}</p>
      <div class="tags">${tags}</div>
      ${reason}
    </div>
    <div class="job-side">
      <span class="status s-${esc(s.replace(/\s+/g, "-").toLowerCase())}">${esc(s)}</span>
      <span class="muted small-text">${esc(j.source)} · found ${esc(j.found_at || "")}</span>
    </div>
  </article>`;
}

function filteredJobs() {
  const q = $("#q").value.trim().toLowerCase();
  const fs = $("#f-status").value;
  const fr = $("#f-region").value;
  const role = $("#f-role").value;
  const onlyOpen = $("#f-open").checked;
  return state.jobs.filter((j) => {
    const s = statusOf(j);
    if (fs === "active" && s === "Skipped") return false;
    if (fs && fs !== "active" && fs !== "all" && s !== fs) return false;
    if (fr && j.region !== fr) return false;
    if (role === "flutter" && !isFlutter(j)) return false;
    if (role === "android" && (isFlutter(j) || (j.flags || []).includes("multi_stack"))) return false;
    if (role === "mobile" && !(j.flags || []).includes("multi_stack")) return false;
    if (onlyOpen && !j.open && !state.status[j.id]) return false;
    if (q && !`${j.title} ${j.company} ${j.location}`.toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderJobs() {
  const list = filteredJobs();
  $("#count").textContent = `${list.length} of ${state.jobs.length} jobs`;
  $("#job-list").innerHTML = list.length
    ? list.map(card).join("")
    : `<p class="muted center">${state.jobs.length ? "No jobs match these filters." : "No jobs yet. Searches run 6 times a day (about 7 AM to 10 PM Karachi time), or press Run search now on the Stats tab."}</p>`;
}

function renderReady() {
  const list = state.jobs.filter((j) => statusOf(j) === "Ready to apply");
  $("#ready-list").innerHTML = list.length ? list.map(card).join("") : `<p class="muted center">Nothing waiting.</p>`;
}

function renderStats() {
  const by = (fn) => state.jobs.reduce((m, j) => { const k = fn(j); m[k] = (m[k] || 0) + 1; return m; }, {});
  const st = by(statusOf);
  const cards = [
    ["Active jobs", state.jobs.filter((j) => statusOf(j) !== "Skipped").length],
    ["Applied", st["Applied"] || 0],
    ["Interviews", st["Interview"] || 0],
    ["Offers", st["Offer"] || 0],
    ["Saudi Arabia", state.jobs.filter((j) => j.region === "saudi" && statusOf(j) !== "Skipped").length],
    ["Japan", state.jobs.filter((j) => j.region === "japan" && statusOf(j) !== "Skipped").length],
  ];
  $("#stat-cards").innerHTML = cards.map(([k, v]) => `<div class="stat"><b>${v}</b><span>${k}</span></div>`).join("");

  const run = state.runs[0];
  if (!run) { $("#run-log").innerHTML = `<p class="muted">No search has run yet.</p>`; return; }
  const ok = run.sources.filter((s) => s.ok);
  const failed = run.sources.filter((s) => !s.ok);
  const s = run.summary || {};
  $("#run-log").innerHTML = `
    <p>${esc(new Date(run.run_at).toLocaleString())}: ${s.collected ?? 0} jobs read, <b>${s.kept ?? 0} kept</b>, ${s.skipped ?? 0} skipped.
    ${ok.length} of ${run.sources.length} sources answered. ${run.new_boards.length} new company boards found.</p>
    <details><summary>Sources that returned jobs (${ok.filter((x) => x.jobs).length})</summary>
      <ul class="cols">${ok.filter((x) => x.jobs).map((x) => `<li>${esc(x.source)}: ${x.jobs}</li>`).join("")}</ul></details>
    <details><summary>Sources that failed (${failed.length})</summary>
      <ul class="cols">${failed.map((x) => `<li>${esc(x.source)}: ${esc(x.error)}</li>`).join("")}</ul></details>`;
}

function renderSettings() {
  const f = $("#settings-form");
  const s = state.settings;
  ["japanese", "arabic"].forEach((n) => {
    f[n].innerHTML = LEVELS.map((l) => `<option value="${l}">${l[0].toUpperCase() + l.slice(1)}</option>`).join("");
    f[n].value = s.languages?.[n] || "none";
  });
  f.paused.checked = !!s.paused;
  f.daily_cap.value = s.daily_cap ?? 15;
  f.salary_floor_usd_year.value = s.salary_floor_usd_year ?? "";
  f.remote_worldwide.checked = s.locations?.remote_worldwide !== false;
  f.keep_onsite_with_relocation.checked = s.locations?.keep_onsite_with_relocation !== false;
  f.blocklist.value = (s.blocklist || []).join("\n");
  f.blocked_countries.value = (s.blocked_countries || []).join("\n");
  const ap = s.apply || {}; const a = ap.answers || {};
  f.apply_mode.value = ap.mode || "dry_run";
  ["start_date", "notice_period", "salary_pakistan", "salary_international", "relocation", "sponsorship_remote",
    "sponsorship_relocation", "phone", "email", "years_experience"].forEach((k) => { if (a[k] != null) f[k].value = a[k]; });
  f.custom.value = Object.entries(ap.custom || {}).map(([q, v]) => `${q} = ${v}`).join("\n");
}

// ------------------------------------------------------------ detail dialog

async function openDetail(id) {
  const j = state.jobs.find((x) => x.id === id);
  if (!j) return;
  state.current = j;
  const rec = state.status[id] || {};
  $("#d-title").textContent = j.title;
  $("#d-sub").textContent = `${j.company} · ${j.location || ""} · ${j.region_label || ""}${j.salary ? " · " + j.salary : ""}`;
  $("#d-links").innerHTML = [
    j.url && `<a class="button ghost" href="${esc(j.url)}" target="_blank" rel="noopener">View job</a>`,
    j.apply_url && j.apply_url !== j.url && `<a class="button ghost" href="${esc(j.apply_url)}" target="_blank" rel="noopener">Apply page</a>`,
    `<span class="muted small-text">${esc(j.source)} · ${esc(j.ats)}${j.posted ? " · posted " + esc(j.posted) : ""}</span>`,
  ].filter(Boolean).join("");
  renderFiles(id);
  renderApply(id);
  $("#d-status").innerHTML = STATUSES.map((s) => `<option>${s}</option>`).join("");
  $("#d-status").value = statusOf(j);
  $("#d-notes").value = rec.notes || "";
  $("#d-msg").textContent = j.skip_reason && statusOf(j) === "Skipped" ? `Skipped automatically: ${j.skip_reason}` : "";
  $("#d-history").innerHTML = (rec.history || []).map((h) => `${esc(h.at.slice(0, 10))}: ${esc(h.status)}`).join(" → ");
  $("#d-desc").textContent = "Loading...";
  $("#detail").showModal();
  try {
    const d = await readRaw(`data/jobs/${id}.json`);
    $("#d-desc").textContent = d.description || "No description.";
  } catch {
    $("#d-desc").textContent = "Description not available.";
  }
}

const fmtTime = (iso) => new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
// A request is waiting while it is newer than the result it asked for.
const tailorPending = (id) => { const r = state.requests.tailor[id]; const t = state.tailored[id];
  return r && (!t || t.quick || t.at < r.at) ? r : null; };
const applyPending = (id) => { const r = state.requests.apply[id]; const a = state.applications[id];
  return r && (!a || (a.at || "") < r.at) ? r : null; };

function renderFiles(id) {
  const j = state.jobs.find((x) => x.id === id);
  const tf = state.tailored[id];
  const ready = statusOf(j) === "Ready to apply";
  const waiting = tailorPending(id);
  const tailorBtn = !ready ? "" : waiting
    ? `<p class="muted small-text">Tailoring requested ${esc(fmtTime(waiting.at))}. Claude usually finishes in 3 to 6 minutes; reload the page after that.</p>`
    : `<div class="row wrap"><button class="small" data-tailor="${esc(id)}">${tf && !tf.quick ? "Tailor again" : "Tailor resume"}</button>
       <span class="muted small-text">Claude writes a resume and cover letter for this job (uses your Claude plan).</span></div>`;
  $("#d-files").innerHTML = (tf
    ? `<b>${tf.quick ? "Standard version" : "Tailored for this job"}</b> <span class="muted small-text">${esc(tf.at.slice(0, 10))}</span><div class="row wrap">` +
      [["resume_pdf", "Resume PDF"], ["cover_letter_pdf", "Cover letter PDF"]]
        .filter(([k]) => tf.files[k])
        .map(([k, label]) => `<button class="ghost small" data-file="${esc(tf.files[k])}">${label}</button>`).join("") +
      `</div>${tf.notes && !tf.quick ? `<p class="muted small-text">${esc(tf.notes)}</p>` : ""}`
    : (ready
      ? `<p class="muted small-text">Your standard resume and cover letter PDFs are being made now (about 2 minutes).</p>`
      : `<p class="muted small-text">Set this job to "Ready to apply" to get a resume and cover letter for it.</p>`)) + tailorBtn;
}

async function addRequest(kind, id) {
  const j = state.jobs.find((x) => x.id === id);
  $("#d-msg").textContent = "Sending...";
  for (let attempt = 0; attempt < 3; attempt++) {
    let fresh;
    try { fresh = await readWithSha("data/requests.json"); } catch (e) { if (e.status !== 404) throw e; fresh = { value: {}, sha: undefined }; }
    const all = { tailor: {}, apply: {}, ...fresh.value };
    all[kind][id] = { at: new Date().toISOString() };
    try {
      await writeJson("data/requests.json", all, fresh.sha, `${kind === "tailor" ? "Tailor" : "Apply"}: ${j.company} - ${j.title}`);
      state.requests = all;
      $("#d-msg").textContent = kind === "tailor" ? "Tailoring started." : "Applying started. It takes a few minutes; reload after that.";
      renderFiles(id); renderApply(id);
      return;
    } catch (e) {
      if (e.status !== 409 && e.status !== 422) { $("#d-msg").textContent = `Could not send (${e.message}).`; return; }
    }
  }
  $("#d-msg").textContent = "Could not send, please try again.";
}

function renderApply(id) {
  const box = $("#d-apply");
  const j = state.jobs.find((x) => x.id === id) || { id };
  const a = appOf(j);
  const tf = state.tailored[id];
  const canAuto = statusOf(j) === "Ready to apply" && AUTO_ATS.includes(j.ats) && tf && a?.result !== "submitted";
  const waiting = applyPending(id);
  const live = state.settings?.apply?.mode === "live";
  const applyBtn = !canAuto ? "" : waiting
    ? `<p class="muted small-text">Apply requested ${esc(fmtTime(waiting.at))}. The bot usually finishes in 3 to 5 minutes; reload the page after that.</p>`
    : `<div class="row wrap"><button class="small" data-apply="${esc(id)}">Auto apply</button>
       <span class="muted small-text">${live ? "The bot fills this form and submits it" : "Dry run: the bot fills the form but does not submit"} with the ${tf.quick ? "standard" : "tailored"} files. It doesn't use your Claude plan.</span></div>`;
  if (!a && !applyBtn) { box.hidden = true; box.innerHTML = ""; return; }
  box.hidden = false;
  if (!a) { box.innerHTML = applyBtn; return; }
  const missing = (a.missing || []).length
    ? `<p><b>Questions with no saved answer:</b></p><ul>${a.missing.map((m) => `<li>${esc(m)}</li>`).join("")}</ul>
       <p class="muted small-text">Add answers in Settings → "Answers to other questions", as: question = answer. The next run fills them in.</p>` : "";
  const filled = (a.filled || []).length
    ? `<details><summary>What was filled (${a.filled.length})</summary><ul>${a.filled.map((x) =>
        `<li>${esc(x.question)}: <b>${esc(x.answer)}</b>${x.error ? ` <span class="error">(failed: ${esc(x.error)})</span>` : ""}</li>`).join("")}</ul></details>` : "";
  box.innerHTML = `<b>Application: ${esc(APP_LABEL[a.result] || a.result)}</b> ${a.at ? `<span class="muted small-text">${esc(a.at.slice(0, 16).replace("T", " "))} UTC</span>` : ""}
    <p class="muted small-text">${esc(a.reason || "")}</p>
    <div class="row wrap">
      ${a.form_url ? `<a class="button ghost small" href="${esc(a.form_url)}" target="_blank" rel="noopener">${a.result === "manual" ? "Open the apply page" : "Open the form"}</a>` : ""}
      ${a.screenshot ? `<button class="ghost small" data-shot="${esc(a.screenshot)}">Show screenshot</button>` : ""}
    </div>${applyBtn}${missing}${filled}<div class="shot"></div>`;
}

async function saveStatus() {
  const j = state.current;
  const newStatus = $("#d-status").value;
  const notes = $("#d-notes").value.trim();
  $("#d-msg").textContent = "Saving...";
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fresh = await readWithSha("data/status.json");
      const all = fresh.value;
      const rec = all[j.id] || { history: [] };
      if (rec.status !== newStatus) rec.history = [...(rec.history || []), { status: newStatus, at: new Date().toISOString() }];
      rec.status = newStatus;
      rec.notes = notes;
      rec.updated = new Date().toISOString();
      all[j.id] = rec;
      state.statusSha = await writeJson("data/status.json", all, fresh.sha, `Status: ${j.company} - ${j.title} -> ${newStatus}`);
      state.status = all;
      $("#d-msg").textContent = "Saved.";
      $("#d-history").innerHTML = rec.history.map((h) => `${esc(h.at.slice(0, 10))}: ${esc(h.status)}`).join(" → ");
      renderJobs(); renderReady(); renderFiles(j.id); renderApply(j.id);
      return;
    } catch (e) {
      if (e.status !== 409 && e.status !== 422) { $("#d-msg").textContent = `Could not save (${e.message}).`; return; }
    }
  }
  $("#d-msg").textContent = "Could not save, please try again.";
}

// ------------------------------------------------------------ settings + run

async function saveSettings(ev) {
  ev.preventDefault();
  const f = ev.target;
  const msg = $("#settings-msg");
  msg.textContent = "Saving...";
  try {
    const fresh = await readWithSha("config/settings.json");
    const s = fresh.value;
    s.paused = f.paused.checked;
    s.daily_cap = Number(f.daily_cap.value || 0);
    s.salary_floor_usd_year = f.salary_floor_usd_year.value ? Number(f.salary_floor_usd_year.value) : null;
    s.locations = { ...(s.locations || {}), remote_worldwide: f.remote_worldwide.checked, keep_onsite_with_relocation: f.keep_onsite_with_relocation.checked };
    s.languages = { japanese: f.japanese.value, arabic: f.arabic.value };
    s.blocklist = f.blocklist.value.split("\n").map((x) => x.trim()).filter(Boolean);
    s.blocked_countries = f.blocked_countries.value.split("\n").map((x) => x.trim()).filter(Boolean);
    s.apply = s.apply || {}; s.apply.answers = s.apply.answers || {};
    if (f.apply_mode.value === "live" && s.apply.mode !== "live" &&
        !confirm("Live mode submits real applications to companies. Turn it on?")) { f.apply_mode.value = s.apply.mode || "dry_run"; }
    s.apply.mode = f.apply_mode.value;
    ["start_date", "notice_period", "salary_pakistan", "salary_international", "relocation", "sponsorship_remote",
      "sponsorship_relocation", "phone", "email", "years_experience"].forEach((k) => { s.apply.answers[k] = f[k].value.trim(); });
    s.apply.custom = Object.fromEntries(f.custom.value.split("\n").map((l) => l.split(/\s=\s|=/)).filter((x) => x.length >= 2)
      .map(([q, ...v]) => [q.trim(), v.join("=").trim()]).filter(([q, v]) => q && v));
    s.apply.updated = new Date().toISOString();
    state.settingsSha = await writeJson("config/settings.json", s, fresh.sha, "Settings updated from dashboard");
    state.settings = s;
    msg.textContent = "Saved. The next search uses these settings.";
  } catch (e) {
    msg.textContent = `Could not save (${e.message}).`;
  }
}

async function runNow() {
  const msg = $("#run-msg");
  msg.textContent = "Starting...";
  try {
    await gh(`/repos/${state.repo}/actions/workflows/daily-search.yml/dispatches`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ref: "main" }),
    });
    msg.textContent = "Search started. It usually finishes in 1 to 3 minutes; reload this page after that.";
  } catch (e) {
    msg.textContent = e.status === 403
      ? "Your key can't start runs. Add the permission Actions: Read and write to the token, or run it from the Actions tab on GitHub."
      : `Could not start (${e.message}).`;
  }
}

// ------------------------------------------------------------ start

async function start() {
  if (!state.token) { $("#login").hidden = false; return; }
  try {
    await loadAll();
  } catch (e) {
    $("#loading").hidden = true;
    $("#login").hidden = false;
    const err = $("#login-error");
    err.hidden = false;
    err.textContent = e.status === 401 ? "That key was refused. Check it and try again."
      : e.status === 404 ? "Repository not found, or the key has no access to it."
      : `Could not load your data (${e.message}).`;
    return;
  }
  $("#login").hidden = true;
  $("#tabs").hidden = false;
  $("#signout").hidden = false;
  $("#f-status").innerHTML = `<option value="active">All except skipped</option><option value="all">All, with skipped</option>` +
    STATUSES.map((s) => `<option>${s}</option>`).join("");
  const tab = location.hash.slice(1);
  showTab(["jobs", "ready", "stats", "settings"].includes(tab) ? tab : "jobs");
}

$("#login-form").addEventListener("submit", (ev) => {
  ev.preventDefault();
  state.token = $("#token").value.trim();
  state.repo = $("#repo").value.trim();
  localStorage.setItem("jh_token", state.token);
  localStorage.setItem("jh_repo", state.repo);
  $("#login-error").hidden = true;
  start();
});
$("#signout").addEventListener("click", () => { localStorage.removeItem("jh_token"); location.reload(); });
document.querySelectorAll("#tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));
["#q", "#f-status", "#f-region", "#f-role", "#f-open"].forEach((s) => $(s).addEventListener("input", renderJobs));
document.addEventListener("click", (ev) => {
  const el = ev.target.closest(".job");
  if (el) openDetail(el.dataset.id);
});
document.addEventListener("keydown", (ev) => {
  if (ev.key === "Enter" && ev.target.classList?.contains("job")) openDetail(ev.target.dataset.id);
});
$("#d-files").addEventListener("click", async (ev) => {
  const btn = ev.target.closest("button[data-file]");
  if (!btn) return;
  const path = btn.dataset.file;
  btn.disabled = true;
  try {
    const res = await gh(`/repos/${state.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}`, { headers: { Accept: "application/vnd.github.raw+json" } });
    const blob = await res.blob();
    const type = path.endsWith(".pdf") ? "application/pdf" : "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    const url = URL.createObjectURL(new Blob([blob], { type }));
    const a = document.createElement("a");
    a.href = url; a.download = path.split("/").pop();
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  } catch (e) {
    alertBox(`Could not download (${e.message}).`);
  } finally { btn.disabled = false; }
});
$("#d-apply").addEventListener("click", async (ev) => {
  const btn = ev.target.closest("button[data-shot]");
  if (!btn) return;
  btn.disabled = true;
  try {
    const res = await gh(`/repos/${state.repo}/contents/${btn.dataset.shot}?t=${Date.now()}`, { headers: { Accept: "application/vnd.github.raw+json" } });
    const url = URL.createObjectURL(new Blob([await res.blob()], { type: "image/jpeg" }));
    $("#d-apply .shot").innerHTML = `<img src="${url}" alt="Screenshot of the filled form">`;
  } catch (e) {
    alertBox(`Could not load the screenshot (${e.message}).`);
  } finally { btn.disabled = false; }
});
document.querySelector("#detail").addEventListener("click", async (ev) => {
  const t = ev.target.closest("button[data-tailor]");
  const a = ev.target.closest("button[data-apply]");
  if (!t && !a) return;
  const btn = t || a;
  if (a && state.settings?.apply?.mode === "live" && !confirm("Submit a real application to this company now?")) return;
  btn.disabled = true;
  try { await addRequest(t ? "tailor" : "apply", btn.dataset.tailor || btn.dataset.apply); }
  catch (e) { alertBox(`Could not send (${e.message}).`); btn.disabled = false; }
});
function alertBox(msg) { $("#d-msg").textContent = msg; }
$("#d-close").addEventListener("click", () => $("#detail").close());
$("#d-save").addEventListener("click", saveStatus);
$("#settings-form").addEventListener("submit", saveSettings);
$("#run-now").addEventListener("click", runNow);

start();
