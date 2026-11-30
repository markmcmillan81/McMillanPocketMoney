// McMillan Pocket Money — front end. Plain JS, no build step.
(() => {
  const $app = document.getElementById("app");
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const LS = { key: "pm.key", who: "pm.who" };
  let state = null;
  let online = true;
  let openSheet = null;

  // ---------- helpers ----------
  const getKey = () => localStorage.getItem(LS.key) || "";
  const getWho = () => localStorage.getItem(LS.who) || "";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const gbp = (p) => (p < 0 ? "−" : "") + "£" + (Math.abs(p) / 100).toFixed(2);
  const toPence = (v) => { const n = parseFloat(String(v).replace(/[£,\s]/g, "")); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
  const todayISO = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
  const niceDate = (iso) => {
    const t = todayISO();
    const y = new Date(new Date(t + "T12:00:00Z").getTime() - 864e5).toISOString().slice(0, 10);
    if (iso === t) return "Today";
    if (iso === y) return "Yesterday";
    const d = new Date(iso + "T12:00:00Z");
    return d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", ...(iso.slice(0, 4) !== t.slice(0, 4) ? { year: "numeric" } : {}), timeZone: "UTC" });
  };
  const photoUrl = (id, v) => `/api/photo/${encodeURIComponent(id)}?v=${v}&k=${encodeURIComponent(getKey())}`;
  const initial = (n) => esc((n || "?").trim().charAt(0).toUpperCase());
  const avatar = (c) => `<div class="avatar" style="--c:${c.color}">${c.photoV ? `<img src="${photoUrl(c.id, c.photoV)}" alt="">` : initial(c.name)}</div>`;
  const balanceOf = (id) => state.txns.filter((t) => t.childId === id).reduce((s, t) => s + t.amount, 0);
  const child = (id) => state.children.find((c) => c.id === id);
  const sorted = () => [...state.children].sort((a, b) => a.order - b.order);

  function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg; el.classList.add("show");
    clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("show"), 2200);
  }

  async function api(path, opts = {}) {
    const res = await fetch("/api/" + path, {
      ...opts,
      headers: { "content-type": "application/json", "x-family-key": getKey(), ...(opts.headers || {}) },
    });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { localStorage.removeItem(LS.key); render(); throw new Error(data.error || "Wrong PIN"); }
    if (!res.ok) throw new Error(data.error || "Something went wrong");
    return data;
  }

  // true while someone is part-way through typing, so a background refresh doesn't wipe it
  const busyTyping = () => !!openSheet ||
    [...$app.querySelectorAll("#desc, #amt, .wk")].some((i) => i === document.activeElement || (i.id !== "date" && !i.classList.contains("wk") && i.value));

  async function load(quiet) {
    try {
      const next = await api("state");
      const changed = JSON.stringify(next) !== JSON.stringify(state);
      state = next; online = true;
      if (!quiet) render();
      else if (changed && !busyTyping()) { const y = window.scrollY; render(); window.scrollTo(0, y); }
    } catch (e) {
      online = false;
      if (!quiet) toast(e.message);
      if (!state) renderError(e.message);
    }
  }

  async function op(body, msg) {
    try {
      state = await api("op", { method: "POST", body: JSON.stringify({ ...body, by: getWho() }) });
      closeSheet(); render(); if (msg) toast(msg);
      return true;
    } catch (e) { toast(e.message); return false; }
  }

  // ---------- routing ----------
  const route = () => {
    const h = location.hash.replace(/^#\/?/, "");
    const [page, id] = h.split("/");
    return { page: page || "home", id };
  };
  window.addEventListener("hashchange", () => { closeSheet(); render(); window.scrollTo(0, 0); });

  function render() {
    if (!getKey()) return renderLogin();
    if (!state) { $app.innerHTML = `<p class="footnote">Loading…</p>`; return; }
    const r = route();
    if (r.page === "child" && child(r.id)) return renderChild(child(r.id));
    if (r.page === "settings") return renderSettings();
    return renderHome();
  }

  function renderError(msg) {
    $app.innerHTML = `<div class="login"><h1>Can't connect</h1><p>${esc(msg)}</p><button class="primary" id="retry">Try again</button></div>`;
    document.getElementById("retry").onclick = () => load();
  }

  // ---------- login ----------
  function renderLogin() {
    let who = getWho();
    $app.innerHTML = `
      <div class="login">
        <img class="logo" src="/icons/icon-192.png" alt="">
        <h1>McMillan Pocket Money</h1>
        <p>Enter the family PIN to get started.</p>
        <form class="panel" id="loginForm">
          <label class="field"><span>Family PIN</span><input id="pin" type="password" autocomplete="current-password" required></label>
          <div class="field"><span>Who's using this phone?</span>
            <div class="who">${["Mark", "Rachel", "Other"].map((n) => `<button type="button" data-n="${n}" class="${who === n ? "on" : ""}">${n}</button>`).join("")}</div>
          </div>
          <button class="primary" type="submit">Open</button>
        </form>
      </div>`;
    $app.querySelectorAll(".who button").forEach((b) => b.onclick = () => {
      who = b.dataset.n; $app.querySelectorAll(".who button").forEach((x) => x.classList.toggle("on", x === b));
    });
    document.getElementById("loginForm").onsubmit = async (e) => {
      e.preventDefault();
      const pin = document.getElementById("pin").value.trim();
      const res = await fetch("/api/auth", { headers: { "x-family-key": pin } });
      if (!res.ok) { const d = await res.json().catch(() => ({})); return toast(d.error || "Wrong PIN"); }
      localStorage.setItem(LS.key, pin);
      if (who) localStorage.setItem(LS.who, who);
      load();
    };
  }

  // ---------- home ----------
  function renderHome() {
    const fam = state.familyPhotoV;
    $app.innerHTML = `
      <header class="hero ${fam ? "has-photo" : ""}">
        ${fam ? `<img src="${photoUrl("family", fam)}" alt="The McMillans">` : ""}
        <a class="icon-btn" href="#/settings" aria-label="Settings">${ICON_COG}</a>
        <div class="title"><h1>McMillan<br>Pocket Money</h1>
          <div class="sub"><span class="sync ${online ? "" : "off"}"></span>Pocket money goes in every ${DAYS[state.payday]}</div></div>
      </header>
      <section class="kids">
        ${sorted().map((c) => {
          const bal = balanceOf(c.id);
          return `<a class="kid" href="#/child/${encodeURIComponent(c.id)}" style="--c:${c.color}; text-decoration:none; color:inherit">
            ${avatar(c)}
            <div class="info">
              <div class="name">${esc(c.name)}</div>
              <div class="bal ${bal < 0 ? "neg" : ""}">${gbp(bal)}</div>
              <div class="rate">${c.weekly ? `${gbp(c.weekly)} a week` : "No weekly amount set"}</div>
            </div>
            <div class="chev">›</div>
          </a>`;
        }).join("")}
      </section>
      <p class="footnote">Tap a name to add a spend or see the history.</p>`;
  }

  // ---------- child ----------
  function renderChild(c) {
    const bal = balanceOf(c.id);
    const txns = state.txns.filter((t) => t.childId === c.id)
      .sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at);
    let run = 0;
    const rows = txns.map((t) => ({ ...t, run: (run += t.amount) })).reverse();
    $app.innerHTML = `
      <div class="topbar">
        <a class="back" href="#/">‹ All</a>
        <button class="pill-btn" id="editChild">Edit ${esc(c.name)}</button>
      </div>
      <div class="child-head" style="--c:${c.color}">
        ${avatar(c)}
        <h2>${esc(c.name)}</h2>
        <div class="bal ${bal < 0 ? "neg" : ""}">${gbp(bal)}</div>
        <div class="rate">${c.weekly ? `${gbp(c.weekly)} every ${DAYS[state.payday]}` : "No weekly amount set — tap Edit"}</div>
      </div>

      <form class="panel" id="addForm" style="--c:${c.color}">
        <div class="seg">
          <button type="button" data-type="spend" class="on">Spend</button>
          <button type="button" data-type="topup">Add money</button>
        </div>
        <label class="field"><span>What for?</span><input id="desc" placeholder="e.g. Sweets at the shop" maxlength="80" autocomplete="off"></label>
        <div class="row">
          <label class="field"><span>Amount</span><div class="money"><input id="amt" inputmode="decimal" placeholder="0.00" autocomplete="off" required></div></label>
          <label class="field"><span>Date</span><input id="date" type="date" value="${todayISO()}" required></label>
        </div>
        <button class="primary" type="submit" id="addBtn">Add spend</button>
      </form>

      <section class="panel">
        <h3>History</h3>
        ${rows.length ? `<ul class="log">${rows.map((t) => `
          <li data-id="${t.id}">
            <div class="desc">${esc(t.desc)}${t.type === "allowance" ? `<span class="tag">Weekly</span>` : ""}</div>
            <div class="amt ${t.amount < 0 ? "minus" : "plus"}">${t.amount < 0 ? "" : "+"}${gbp(t.amount)}</div>
            <div class="meta">${niceDate(t.date)}${t.by && t.by !== "Auto" ? ` · ${esc(t.by)}` : ""}</div>
            <div class="run">Balance ${gbp(t.run)}</div>
          </li>`).join("")}</ul>` : `<p class="empty">Nothing yet. Pocket money will appear here each ${DAYS[state.payday]}.</p>`}
      </section>`;

    let type = "spend";
    const form = document.getElementById("addForm");
    form.querySelectorAll(".seg button").forEach((b) => b.onclick = () => {
      type = b.dataset.type;
      form.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("on", x === b));
      document.getElementById("addBtn").textContent = type === "spend" ? "Add spend" : "Add money";
      document.getElementById("desc").placeholder = type === "spend" ? "e.g. Sweets at the shop" : "e.g. Birthday money from Granny";
    });
    form.onsubmit = async (e) => {
      e.preventDefault();
      const amount = toPence(document.getElementById("amt").value);
      if (!(amount > 0)) return toast("Enter an amount");
      const btn = document.getElementById("addBtn"); btn.disabled = true;
      const ok = await op({ op: "addTxn", childId: c.id, type, amount, desc: document.getElementById("desc").value, date: document.getElementById("date").value },
        type === "spend" ? `${gbp(amount)} spend added` : `${gbp(amount)} added`);
      if (!ok) btn.disabled = false;
    };
    $app.querySelectorAll(".log li").forEach((li) => li.onclick = () => editTxnSheet(state.txns.find((t) => t.id === li.dataset.id), c));
    document.getElementById("editChild").onclick = () => editChildSheet(c);
  }

  // ---------- sheets ----------
  function sheet(html, color) {
    closeSheet();
    const el = document.createElement("div");
    el.className = "scrim";
    el.innerHTML = `<div class="sheet" style="--c:${color || "var(--accent)"}">${html}</div>`;
    el.addEventListener("click", (e) => { if (e.target === el) closeSheet(); });
    document.body.appendChild(el); openSheet = el;
    return el;
  }
  function closeSheet() { if (openSheet) { openSheet.remove(); openSheet = null; } }

  function editTxnSheet(t, c) {
    if (!t) return;
    const isAllow = t.type === "allowance";
    const el = sheet(`
      <h3>Edit entry</h3>
      <form id="txForm">
        ${isAllow ? "" : `<div class="seg">
          <button type="button" data-type="spend" class="${t.type === "spend" ? "on" : ""}">Spend</button>
          <button type="button" data-type="topup" class="${t.type === "topup" ? "on" : ""}">Add money</button></div>`}
        <label class="field"><span>Description</span><input id="eDesc" value="${esc(t.desc)}" maxlength="80"></label>
        <div class="row">
          <label class="field"><span>Amount</span><div class="money"><input id="eAmt" inputmode="decimal" value="${(Math.abs(t.amount) / 100).toFixed(2)}"></div></label>
          <label class="field"><span>Date</span><input id="eDate" type="date" value="${t.date}"></label>
        </div>
        <button class="primary" type="submit">Save</button>
        <button class="danger" type="button" id="eDel">Delete entry</button>
        <button class="ghost" type="button" id="eCancel">Cancel</button>
      </form>`, c.color);
    let type = t.type;
    el.querySelectorAll(".seg button").forEach((b) => b.onclick = () => {
      type = b.dataset.type; el.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("on", x === b));
    });
    el.querySelector("#eCancel").onclick = closeSheet;
    el.querySelector("#eDel").onclick = () => { if (confirm("Delete this entry?")) op({ op: "deleteTxn", id: t.id }, "Deleted"); };
    el.querySelector("#txForm").onsubmit = (e) => {
      e.preventDefault();
      const amount = toPence(el.querySelector("#eAmt").value);
      if (!(amount > 0)) return toast("Enter an amount");
      op({ op: "editTxn", id: t.id, type, amount, desc: el.querySelector("#eDesc").value, date: el.querySelector("#eDate").value }, "Saved");
    };
  }

  function editChildSheet(c) {
    const el = sheet(`
      <h3>Edit ${esc(c.name)}</h3>
      <form id="cForm">
        <div class="photo-pick">${avatar(c)}<label>Change photo<input type="file" accept="image/*" id="cPhoto"></label></div>
        <label class="field"><span>Name</span><input id="cName" value="${esc(c.name)}" maxlength="30"></label>
        <label class="field"><span>Weekly pocket money (paid every ${DAYS[state.payday]})</span>
          <div class="money"><input id="cWeekly" inputmode="decimal" value="${(c.weekly / 100).toFixed(2)}"></div></label>
        <p class="footnote" style="text-align:left;margin:0 0 12px">A new amount applies from the next ${DAYS[state.payday]}. Past weeks stay as they were.</p>
        <button class="primary" type="submit">Save</button>
        <button class="ghost" type="button" id="cCancel">Cancel</button>
      </form>`, c.color);
    el.querySelector("#cCancel").onclick = closeSheet;
    el.querySelector("#cPhoto").onchange = (e) => uploadPhoto(e.target.files[0], c.id, 700, true);
    el.querySelector("#cForm").onsubmit = (e) => {
      e.preventDefault();
      const weekly = toPence(el.querySelector("#cWeekly").value || "0");
      if (!(weekly >= 0)) return toast("Check the weekly amount");
      op({ op: "updateChild", id: c.id, name: el.querySelector("#cName").value, weekly }, "Saved");
    };
  }

  // ---------- settings ----------
  function renderSettings() {
    const who = getWho();
    $app.innerHTML = `
      <div class="topbar"><a class="back" href="#/">‹ Back</a></div>
      <h2 style="font-size:28px;margin:4px 0 16px">Settings</h2>

      <section class="panel">
        <h3>Pay day</h3>
        <label class="field"><span>Weekly pocket money goes in every</span>
          <select id="payday">${DAYS.map((d, i) => `<option value="${i}" ${i === state.payday ? "selected" : ""}>${d}</option>`).join("")}</select></label>
      </section>

      <section class="panel">
        <h3>Weekly amounts</h3>
        ${sorted().map((c) => `<label class="field"><span>${esc(c.name)}</span><div class="money"><input data-id="${c.id}" class="wk" inputmode="decimal" value="${(c.weekly / 100).toFixed(2)}"></div></label>`).join("")}
        <button class="primary" id="saveWk">Save amounts</button>
      </section>

      <section class="panel">
        <h3>Family photo</h3>
        <div class="photo-pick">
          ${state.familyPhotoV ? `<img src="${photoUrl("family", state.familyPhotoV)}" style="width:120px;height:72px;object-fit:cover;border-radius:12px" alt="">` : ""}
          <label>${state.familyPhotoV ? "Change" : "Add"} family photo<input type="file" accept="image/*" id="famPhoto"></label>
        </div>
        <p class="footnote" style="text-align:left;margin:0">Shows across the top of the home screen. Children's photos: open a child and tap Edit.</p>
      </section>

      <section class="panel">
        <h3>This phone</h3>
        <div class="field"><span>Entries made on this phone are marked as</span>
          <div class="who">${["Mark", "Rachel", "Other"].map((n) => `<button type="button" data-n="${n}" class="${who === n ? "on" : ""}">${n}</button>`).join("")}</div></div>
        <button class="ghost" id="signout">Sign out on this phone</button>
      </section>`;

    document.getElementById("payday").onchange = (e) => op({ op: "settings", payday: Number(e.target.value) }, "Pay day updated");
    document.getElementById("saveWk").onclick = async () => {
      const inputs = [...$app.querySelectorAll(".wk")];
      for (const i of inputs) {
        const w = toPence(i.value || "0");
        if (!(w >= 0)) return toast("Check the amounts");
        if (w !== child(i.dataset.id).weekly && !(await op({ op: "updateChild", id: i.dataset.id, weekly: w }))) return;
      }
      toast("Weekly amounts saved");
    };
    document.getElementById("famPhoto").onchange = (e) => uploadPhoto(e.target.files[0], "family", 1400, false);
    $app.querySelectorAll(".who button").forEach((b) => b.onclick = () => {
      localStorage.setItem(LS.who, b.dataset.n);
      $app.querySelectorAll(".who button").forEach((x) => x.classList.toggle("on", x === b));
      toast(`This phone is ${b.dataset.n}`);
    });
    document.getElementById("signout").onclick = () => { if (confirm("Sign out on this phone?")) { localStorage.removeItem(LS.key); state = null; location.hash = ""; render(); } };
  }

  // ---------- photos ----------
  async function uploadPhoto(file, id, maxSide, square) {
    if (!file) return;
    toast("Uploading photo…");
    try {
      const bmp = await loadImage(file);
      let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height;
      if (square) { const s = Math.min(sw, sh); sx = (sw - s) / 2; sy = (sh - s) / 2; sw = sh = s; }
      const scale = Math.min(1, maxSide / Math.max(sw, sh));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(sw * scale); canvas.height = Math.round(sh * scale);
      canvas.getContext("2d").drawImage(bmp, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
      state = await api("photo/" + encodeURIComponent(id), { method: "PUT", body: JSON.stringify({ dataUrl }) });
      closeSheet(); render(); toast("Photo updated");
    } catch (e) { toast(e.message || "Couldn't use that photo"); }
  }
  function loadImage(file) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error("Couldn't read that photo"));
      img.src = URL.createObjectURL(file);
    });
  }

  const ICON_COG = `<svg viewBox="0 0 24 24" fill="none" stroke="#2b2521" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;

  // ---------- live updates: refresh every 15s and whenever the app comes back to the front ----------
  setInterval(() => { if (getKey() && document.visibilityState === "visible") load(true); }, 15000);
  document.addEventListener("visibilitychange", () => { if (getKey() && document.visibilityState === "visible") load(true); });

  render();
  if (getKey()) load();
})();
