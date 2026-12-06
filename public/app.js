// McMillan Pocket Money — front end. Plain JS, no build step.
(() => {
  const $app = document.getElementById("app");
  const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const LS = { key: "pm.key", user: "pm.user", thumbs: "pm.thumbs" };
  const PEOPLE = [
    { id: "mum", name: "Mum", color: "#d46a92", emoji: "👩" },
    { id: "dad", name: "Dad", color: "#3a7bd5", emoji: "👨" },
    { id: "olivia", name: "Olivia", color: "#e8664a" },
    { id: "alice", name: "Alice", color: "#2a9d8f" },
    { id: "maggie", name: "Maggie", color: "#7b5ea7" },
  ];
  let state = null;
  let online = true;
  let openSheet = null;

  // ---------- helpers ----------
  const getKey = () => localStorage.getItem(LS.key) || "";
  const getUser = () => localStorage.getItem(LS.user) || "";
  const signedIn = () => !!getUser();
  const getWho = () => state?.myName || "";
  const isParent = () => state?.role === "parent";
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const gbp = (p) => (p < 0 ? "−" : "") + "£" + (Math.abs(p) / 100).toFixed(2);
  const gbpShort = (p) => (p % 100 ? gbp(p) : (p < 0 ? "−" : "") + "£" + Math.abs(p) / 100);
  const toPence = (v) => { const n = parseFloat(String(v).replace(/[£,\s]/g, "")); return Number.isFinite(n) ? Math.round(n * 100) : NaN; };
  const todayISO = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
  const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const fmtDate = (iso, opts = {}) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", ...opts, timeZone: "UTC" });
  const longDate = (iso) => fmtDate(iso, { weekday: "short", year: iso.slice(0, 4) !== todayISO().slice(0, 4) ? "numeric" : undefined });
  const niceDate = (iso) => {
    const t = todayISO();
    if (iso === t) return "Today";
    if (iso === addDays(t, -1)) return "Yesterday";
    return longDate(iso);
  };
  const photoUrl = (id, v) => `/api/photo/${encodeURIComponent(id)}?v=${v}&u=${encodeURIComponent(getUser())}&k=${encodeURIComponent(getKey())}`;
  const initial = (n) => esc((n || "?").trim().charAt(0).toUpperCase());
  const avatar = (c) => `<div class="avatar" style="--c:${c.color}">${c.photoV ? `<img src="${photoUrl(c.id, c.photoV)}" alt="">` : initial(c.name)}</div>`;
  const balanceOf = (id) => state.txns.filter((t) => t.childId === id).reduce((s, t) => s + t.amount, 0);
  const child = (id) => state.children.find((c) => c.id === id);
  const sorted = () => [...state.children].sort((a, b) => a.order - b.order);

  // next payday strictly after today (today's, if any, has already been paid)
  const nextPayday = (after = todayISO()) => { let d = addDays(after, 1); while (new Date(d + "T12:00:00Z").getUTCDay() !== state.payday) d = addDays(d, 1); return d; };
  const rates = (c) => [...(c.rates || [])].sort((a, b) => a.from.localeCompare(b.from));
  const ageOn = (birthday, d) => { const [by, bm, bd] = birthday.split("-").map(Number); const [y, m, dd] = d.split("-").map(Number); return y - by - (m < bm || (m === bm && dd < bd) ? 1 : 0); };
  const bands = () => [...(state.ageBands || [])].sort((a, b) => a.fromAge - b.fromAge);
  const bandAmount = (age) => bands().filter((b) => b.fromAge <= age).pop()?.amount || 0;
  const onAgeSchedule = (c, d) => c.ageBased && c.birthday && (!c.ageFrom || d >= c.ageFrom);
  const rateOn = (c, d) => onAgeSchedule(c, d) ? bandAmount(ageOn(c.birthday, d)) : rates(c).filter((r) => r.from <= d).pop()?.amount || 0;
  // the next payday on which the weekly amount changes (birthday rise or a planned change)
  function nextChange(c) {
    let d = nextPayday(); const now = rateOn(c, d);
    for (let i = 0; i < 52 * 12; i++) { d = addDays(d, 7); const a = rateOn(c, d); if (a !== now) return { date: d, amount: a, age: c.birthday ? ageOn(c.birthday, d) : null }; }
    return null;
  }

  // ---------- loan maths (mirrors the server) ----------
  const instalment = (L, n, rem) => { let i = n; for (const st of L.stages) { if (i < st.count) return Math.min(st.amount, rem); i -= st.count; } return rem; };
  function loanInfo(L) {
    const total = L.stages.reduce((s, x) => s + x.count, 0);
    const paid = L.payments.reduce((s, p) => s + p.amount, 0);
    const remaining = L.principal - paid;
    let n = L.payments.filter((p) => p.scheduled).length;
    const done = n;
    const plan = [];
    let rem = remaining, d = nextPayday(), guard = 0;
    while (rem > 0 && guard++ < 520) {
      if (d >= L.start) { const amt = instalment(L, n, rem); plan.push({ date: d, amount: amt, n, balloon: n >= total }); rem -= amt; n++; }
      d = addDays(d, 7);
    }
    return { total, paid, remaining, done, plan, next: plan[0], balloon: plan.find((p) => p.balloon), last: plan[plan.length - 1] };
  }
  // collapse the plan into readable runs: "£1 a week × 16 (5 Dec – 20 Mar)"
  function planRuns(plan) {
    const runs = [];
    for (const p of plan) {
      const r = runs[runs.length - 1];
      if (r && !p.balloon && !r.balloon && r.amount === p.amount) { r.count++; r.to = p.date; }
      else runs.push({ amount: p.amount, count: 1, from: p.date, to: p.date, balloon: p.balloon });
    }
    return runs;
  }

  function toast(msg) {
    const el = document.getElementById("toast");
    el.textContent = msg; el.classList.add("show");
    clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove("show"), 2400);
  }

  async function api(path, opts = {}) {
    const res = await fetch("/api/" + path, { ...opts, headers: { "content-type": "application/json", "x-pin": getKey(), "x-user": getUser(), ...(opts.headers || {}) } });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 429) { localStorage.removeItem(LS.key); localStorage.removeItem(LS.user); state = null; render(); throw new Error(data.error || "Wrong PIN"); }
    if (!res.ok) throw new Error(data.error || "Something went wrong");
    return data;
  }

  const busy = () => {
    if (openSheet) return true;
    const a = document.activeElement;
    if (a && ["INPUT", "SELECT", "TEXTAREA"].includes(a.tagName)) return true;
    const r = route();
    if (r.page === "admin" || r.page === "settings") return true;
    return [...$app.querySelectorAll("#desc, #amt")].some((i) => i.value);
  };

  async function load(quiet) {
    try {
      const next = await api("state");
      const changed = JSON.stringify(next) !== JSON.stringify(state);
      state = next; online = true;
      cacheThumbs();
      if (!quiet) render();
      else if (changed && !busy()) { const y = $app.scrollTop; render(); $app.scrollTop = y; }
    } catch (e) {
      online = false;
      if (!quiet) toast(e.message);
      if (!state && signedIn()) renderError(e.message);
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
  const route = () => { const [page, id] = location.hash.replace(/^#\/?/, "").split("/"); return { page: page || "home", id: id && decodeURIComponent(id) }; };
  window.addEventListener("hashchange", () => { closeSheet(); render(); $app.scrollTop = 0; });

  function render() {
    if (!signedIn()) return renderLogin();
    if (!state) { $app.innerHTML = `<p class="footnote">Loading…</p>`; return; }
    const r = route();
    if (r.page === "rules") return renderRules();
    if (r.page === "guide") return renderGuide();
    if (r.page === "child" && child(r.id)) return renderChild(child(r.id));
    if (isParent() && r.page === "admin" && child(r.id)) return renderAdmin(child(r.id));
    if (isParent() && r.page === "settings") return renderSettings();
    return renderHome();
  }

  function renderError(msg) {
    $app.innerHTML = `<div class="login"><h1>Can't connect</h1><p>${esc(msg)}</p><button class="primary" id="retry">Try again</button></div>`;
    document.getElementById("retry").onclick = () => load();
  }

  // ---------- login: pick who you are, then your PIN ----------
  const thumbs = () => { try { return JSON.parse(localStorage.getItem(LS.thumbs) || "{}"); } catch { return {}; } };
  // keep small copies of the children's photos on this phone so the sign-in tiles can show them
  async function cacheThumbs() {
    const t = thumbs(); let changed = false;
    for (const c of state.children) {
      if (!c.photoV) { if (t[c.id]) { delete t[c.id]; changed = true; } continue; }
      if (t[c.id]?.v === c.photoV) continue;
      try {
        const blob = await (await fetch(photoUrl(c.id, c.photoV))).blob();
        const img = await createImageBitmap(blob);
        const cv = document.createElement("canvas"); cv.width = cv.height = 160;
        cv.getContext("2d").drawImage(img, 0, 0, 160, 160);
        t[c.id] = { v: c.photoV, src: cv.toDataURL("image/jpeg", 0.8) }; changed = true;
      } catch {}
    }
    if (changed) try { localStorage.setItem(LS.thumbs, JSON.stringify(t)); } catch {}
  }

  function renderLogin() {
    const t = thumbs();
    const tile = (p) => `<button class="person" data-id="${p.id}" style="--c:${p.color}">
        <div class="avatar" style="--c:${p.color}">${t[p.id] ? `<img src="${t[p.id].src}" alt="">` : p.emoji ? `<span class="emo">${p.emoji}</span>` : initial(p.name)}</div>
        <b>${p.name}</b></button>`;
    $app.innerHTML = `
      <div class="login">
        <img class="logo" src="/icons/icon-192.png?v=2" alt="">
        <h1>McMillan Pocket Money</h1>
        <p>Who's this?</p>
        <div class="people parents">${PEOPLE.slice(0, 2).map(tile).join("")}</div>
        <div class="people kids3">${PEOPLE.slice(2).map(tile).join("")}</div>
      </div>`;
    $app.querySelectorAll(".person").forEach((b) => b.onclick = () => pinSheet(PEOPLE.find((x) => x.id === b.dataset.id)));
  }

  // big on-screen number pad — no phone keyboard
  function pinSheet(p) {
    let pin = "";
    const keys = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "del", "0", "ok"];
    const el = sheet(`
      <div class="pin-head">
        <div class="avatar" style="--c:${p.color}">${thumbs()[p.id] ? `<img src="${thumbs()[p.id].src}" alt="">` : p.emoji ? `<span class="emo">${p.emoji}</span>` : initial(p.name)}</div>
        <h3>Hi ${p.name}!</h3><p class="muted">Enter your PIN</p>
      </div>
      <div class="pin-dots" id="dots"></div>
      <div class="keypad">${keys.map((k) => `<button type="button" data-k="${k}" class="key ${k === "ok" ? "ok" : k === "del" ? "del" : ""}">${k === "del" ? "⌫" : k === "ok" ? "✓" : k}</button>`).join("")}</div>
      <button class="ghost" type="button" id="pCancel">Back</button>`, p.color);
    el.querySelector(".sheet").classList.add("pin-sheet");
    const $dots = el.querySelector("#dots");
    const draw = (err) => {
      $dots.innerHTML = pin.length ? [...pin].map(() => "<i></i>").join("") : `<span class="muted">· · · ·</span>`;
      $dots.classList.toggle("shake", !!err);
    };
    const submit = async () => {
      if (!pin) return;
      const res = await fetch("/api/auth", { headers: { "x-pin": pin, "x-user": p.id } });
      const d = await res.json().catch(() => ({}));
      if (!res.ok) { pin = ""; draw(true); return toast(d.error || "Wrong PIN"); }
      localStorage.setItem(LS.key, pin); localStorage.setItem(LS.user, p.id);
      document.removeEventListener("keydown", onKey);
      closeSheet(); location.hash = ""; load();
    };
    const press = (k) => {
      if (k === "del") pin = pin.slice(0, -1);
      else if (k === "ok") return submit();
      else if (pin.length < 12) pin += k;
      draw();
    };
    const onKey = (e) => { if (!document.body.contains(el)) return document.removeEventListener("keydown", onKey);
      if (/^\d$/.test(e.key)) press(e.key); else if (e.key === "Backspace") press("del"); else if (e.key === "Enter") press("ok"); };
    document.addEventListener("keydown", onKey);
    el.querySelectorAll(".key").forEach((b) => b.onclick = () => press(b.dataset.k));
    el.querySelector("#pCancel").onclick = () => { document.removeEventListener("keydown", onKey); closeSheet(); };
    draw();
  }

  function switchUser() { localStorage.removeItem(LS.key); localStorage.removeItem(LS.user); state = null; location.hash = ""; render(); }

  // ---------- home (parents) ----------
  function rateLine(c, short) {
    const now = rateOn(c, nextPayday());
    const up = nextChange(c);
    let s = now ? `${gbp(now)} a week` : "No pocket money set";
    if (c.loan) { const li = loanInfo(c.loan); if (li.next) s += ` · ${gbpShort(li.next.amount)} to loan`; }
    if (up && !short) s += ` · ${gbpShort(up.amount)} from ${fmtDate(up.date, { year: "numeric" })}`;
    return s;
  }

  function renderHome() {
    $app.innerHTML = `
      <div class="actions">
        <button class="pill-btn" id="switchUser">⇄ Change user</button>
        ${isParent() ? `<a class="icon-btn" href="#/settings" aria-label="Settings">${ICON_COG}</a>` : ""}
      </div>
      <header class="topline">
        <img src="/icons/icon-192.png?v=2" alt="">
        <div><h1>McMillan Pocket Money</h1><div class="sub"><span class="sync ${online ? "" : "off"}"></span>Hi ${esc(state.myName)} · paid every ${DAYS[state.payday]}</div></div>
      </header>
      <section class="kids">
        ${sorted().map((c) => {
          const bal = balanceOf(c.id);
          const li = c.loan && loanInfo(c.loan);
          return `<a class="kid" href="#/child/${encodeURIComponent(c.id)}" style="--c:${c.color}">
            ${avatar(c)}
            <div class="info">
              <div class="name">${esc(c.name)}</div>
              <div class="bal ${bal < 0 ? "neg" : ""}">${gbp(bal)}</div>
              <div class="rate">${rateLine(c, true)}</div>
              ${li && li.remaining > 0 ? `<div class="loan-chip">Loan: ${gbp(li.remaining)} left</div>` : ""}
            </div>
            <div class="chev">›</div>
          </a>`;
        }).join("")}
      </section>
      <div class="tiles">
        <a class="tile" href="#/rules"><span>📜</span><b>Family Rules</b></a>
        <a class="tile money" href="#/guide"><span>💰</span><b>Pocket Money Guide</b></a>
      </div>
      <p class="footnote">${isParent() ? "Tap a name to add a spend or see the history." : "Tap your name to see your history."}</p>`;
    document.getElementById("switchUser")?.addEventListener("click", switchUser);
  }

  // ---------- child page (parents can add/edit; children view only) ----------
  function loanCard(c) {
    if (!c.loan) return "";
    const li = loanInfo(c.loan);
    const pct = Math.min(100, Math.round((li.paid / c.loan.principal) * 100));
    if (li.remaining <= 0) return `<section class="panel loan" style="--c:${c.color}"><h3>Loan paid off 🎉</h3><p class="muted">${gbp(c.loan.principal)} fully repaid.</p></section>`;
    const runs = planRuns(li.plan);
    return `<section class="panel loan" style="--c:${c.color}">
      <div class="loan-top"><h3>Loan${c.loan.note ? ` · ${esc(c.loan.note)}` : ""}</h3><div><b>${gbp(li.remaining)}</b> <span class="muted">left of ${gbp(c.loan.principal)}</span></div></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <ul class="plan">
        ${runs.map((r) => r.balloon
          ? `<li class="balloon"><span>Final balloon payment</span><b>${gbp(r.amount)}</b><em>${longDate(r.from)}</em></li>`
          : `<li><span>${gbp(r.amount)} a week${r.count > 1 ? ` × ${r.count}` : ""}</span><b></b><em>${r.count > 1 ? `${fmtDate(r.from)} – ${fmtDate(r.to, { year: r.to.slice(0, 4) !== r.from.slice(0, 4) ? "numeric" : undefined })}` : longDate(r.from)}</em></li>`).join("")}
      </ul>
      <p class="muted small">Repayments come out of pocket money automatically each ${DAYS[state.payday]}.${li.balloon ? ` Save up for the ${gbp(li.balloon.amount)} balloon!` : ""}</p>
    </section>`;
  }

  function renderChild(c) {
    const parent = isParent();
    const bal = balanceOf(c.id);
    const txns = state.txns.filter((t) => t.childId === c.id).sort((a, b) => a.date.localeCompare(b.date) || a.at - b.at);
    let run = 0;
    const rows = txns.map((t) => ({ ...t, run: (run += t.amount) })).reverse();
    const tag = (t) => t.type === "allowance" ? `<span class="tag">Weekly</span>` : t.type === "loan" ? `<span class="tag loan">Loan</span>` : "";
    $app.innerHTML = `
      <div class="topbar">
        <a class="back" href="#/">‹ Home</a>${parent ? `<a class="pill-btn" href="#/admin/${encodeURIComponent(c.id)}">${ICON_SLIDERS} Admin</a>` : ""}
      </div>
      <div class="child-head" style="--c:${c.color}">
        ${avatar(c)}
        <h2>${esc(c.name)}</h2>
        <div class="bal ${bal < 0 ? "neg" : ""}">${gbp(bal)}</div>
        <div class="rate">${rateLine(c)}</div>
      </div>

      ${parent ? `<form class="panel" id="addForm" style="--c:${c.color}">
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
      </form>` : ""}

      ${loanCard(c)}
      ${parent ? (c.loan && loanInfo(c.loan).remaining > 0
        ? `<button class="ghost loan-btn" id="editLoanBtn">Edit ${esc(c.name)}'s loan</button>`
        : `<button class="ghost loan-btn" id="addLoanBtn">+ Add a loan for ${esc(c.name)}</button>`) : ""}

      <section class="panel">
        <h3>History</h3>
        ${rows.length ? `<ul class="log ${parent ? "" : "readonly"}">${rows.map((t) => `
          <li data-id="${t.id}">
            <div class="desc">${esc(t.desc)}${tag(t)}</div>
            <div class="amt ${t.amount < 0 ? "minus" : "plus"}">${t.amount < 0 ? "" : "+"}${gbp(t.amount)}</div>
            <div class="meta">${niceDate(t.date)}${t.by && !["Auto", "Setup"].includes(t.by) ? ` · ${esc(t.by)}` : ""}</div>
            <div class="run">Balance ${gbp(t.run)}</div>
          </li>`).join("")}</ul>` : `<p class="empty">Nothing yet. Pocket money will appear here each ${DAYS[state.payday]}.</p>`}
      </section>
      ${parent ? "" : `<p class="footnote">Pocket money goes in every ${DAYS[state.payday]}.</p>`}`;

    if (!parent) return;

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
    document.getElementById("addLoanBtn")?.addEventListener("click", () => loanSheet(c, false));
    document.getElementById("editLoanBtn")?.addEventListener("click", () => loanSheet(c, true));
  }

  // ---------- family rules ----------
  const RULE_ICONS = [[/kind/i, "💛"], [/work|best/i, "💪"], [/commit|promise/i, "🤝"], [/device|phone|screen/i, "📵"], [/shout|swear/i, "🤫"],
    [/dish|plate/i, "🍽️"], [/shoe/i, "👟"], [/room|tidy|clean/i, "🧹"], [/bed/i, "🛏️"], [/homework/i, "📚"]];
  const ruleIcon = (t, fallback) => RULE_ICONS.find(([re]) => re.test(t))?.[1] || fallback;

  function renderRules() {
    const R = state.rules || { values: [], rules: [] };
    $app.innerHTML = `
      <div class="topbar"><a class="back" href="#/">‹ Home</a>${isParent() ? `<button class="pill-btn" id="editRules">Edit</button>` : ""}</div>
      <h2 class="page-title">McMillan Family Rules</h2>
      <section class="values">
        <h3 class="rules-h">Our Main Values</h3>
        ${R.values.map((v, i) => `<div class="value v${i % 3}"><span>${ruleIcon(v, "⭐")}</span><b>${esc(v)}</b></div>`).join("")}
      </section>
      <section class="panel">
        <h3 class="rules-h">Other Rules</h3>
        <ul class="rules">${R.rules.map((r) => `<li><span>${ruleIcon(r, "✅")}</span>${esc(r)}</li>`).join("")}</ul>
      </section>`;
    document.getElementById("editRules")?.addEventListener("click", () => {
      const el = sheet(`
        <h3>Edit family rules</h3>
        <form id="rForm">
          <label class="field"><span>Main values — one per line</span><textarea id="rVals" rows="4">${esc(R.values.join("\n"))}</textarea></label>
          <label class="field"><span>Other rules — one per line</span><textarea id="rRules" rows="7">${esc(R.rules.join("\n"))}</textarea></label>
          <button class="primary" type="submit">Save</button>
          <button class="ghost" type="button" id="rCancel">Cancel</button>
        </form>`);
      el.querySelector("#rCancel").onclick = closeSheet;
      const lines = (id) => el.querySelector(id).value.split("\n").map((x) => x.trim()).filter(Boolean);
      el.querySelector("#rForm").onsubmit = (e) => { e.preventDefault(); op({ op: "setRules", values: lines("#rVals"), rules: lines("#rRules") }, "Rules saved"); };
    });
  }

  // ---------- pocket money guide ----------
  function renderGuide() {
    const G = state.guide || { kidsPay: [], parentsPay: [], ideas: [] };
    const B = bands();
    const kids = sorted();
    const bandLabel = (i) => { const from = B[i].fromAge, next = B[i + 1]; return next ? (next.fromAge - 1 > from ? `${from}–${next.fromAge - 1}` : `${from}`) : `${from}+`; };
    const whoIn = (i) => kids.filter((c) => c.ageBased && c.birthday && (() => { const a = ageOn(c.birthday, todayISO()); return a >= B[i].fromAge && (!B[i + 1] || a < B[i + 1].fromAge); })());
    const list = (items, icon) => `<ul class="rules">${items.map((x) => `<li><span>${icon}</span>${esc(x)}</li>`).join("")}</ul>`;
    $app.innerHTML = `
      <div class="topbar"><a class="back" href="#/">‹ Home</a>${isParent() ? `<button class="pill-btn" id="editGuide">Edit</button>` : ""}</div>
      <h2 class="page-title">Pocket Money Guide</h2>

      <section class="panel guide kids-pay">
        <h3 class="rules-h">Your pocket money is for</h3>
        ${list(G.kidsPay, "🛍️")}
      </section>
      <section class="panel guide">
        <h3 class="rules-h">Mum &amp; Dad pay for</h3>
        ${list(G.parentsPay, "🏠")}
      </section>
      <section class="panel guide">
        <h3 class="rules-h">Good ideas</h3>
        ${list(G.ideas, "💡")}
      </section>

      <section class="panel">
        <div class="loan-top"><h3 class="rules-h" style="margin:0">Pocket money by age</h3>${isParent() ? `<button class="pill-btn small-pill" id="editBands">Edit</button>` : ""}</div>
        <table class="bands">
          ${B.map((b, i) => `<tr class="${whoIn(i).length ? "on" : ""}"><td>Age ${bandLabel(i)}</td><td><b>${gbp(b.amount)}</b> a week</td>
            <td>${whoIn(i).map((c) => `<span class="dot" style="--c:${c.color}">${esc(c.name)}</span>`).join("")}</td></tr>`).join("")}
        </table>
        <ul class="next-rises">
          ${kids.map((c) => { const nc = nextChange(c); return nc ? `<li style="--c:${c.color}"><b>${esc(c.name)}</b> goes up to ${gbp(nc.amount)} on ${longDate(nc.date)}${c.birthday && nc.age ? ` (age ${nc.age})` : ""}</li>` : ""; }).join("")}
        </ul>
        <p class="muted small" style="margin-bottom:0">Pocket money goes up automatically on birthdays. It's the same for everyone at the same age, and it's separate from helping at home.</p>
      </section>`;

    document.getElementById("editGuide")?.addEventListener("click", () => {
      const el = sheet(`
        <h3>Edit pocket money guide</h3>
        <form id="gForm">
          <label class="field"><span>Your pocket money is for — one per line</span><textarea id="gKids" rows="7">${esc(G.kidsPay.join("\n"))}</textarea></label>
          <label class="field"><span>Mum & Dad pay for — one per line</span><textarea id="gParents" rows="5">${esc(G.parentsPay.join("\n"))}</textarea></label>
          <label class="field"><span>Good ideas — one per line</span><textarea id="gIdeas" rows="4">${esc(G.ideas.join("\n"))}</textarea></label>
          <button class="primary" type="submit">Save</button>
          <button class="ghost" type="button" id="gCancel">Cancel</button>
        </form>`);
      const lines = (id) => el.querySelector(id).value.split("\n").map((x) => x.trim()).filter(Boolean);
      el.querySelector("#gCancel").onclick = closeSheet;
      el.querySelector("#gForm").onsubmit = (e) => { e.preventDefault(); op({ op: "setGuide", kidsPay: lines("#gKids"), parentsPay: lines("#gParents"), ideas: lines("#gIdeas") }, "Guide saved"); };
    });
    document.getElementById("editBands")?.addEventListener("click", () => {
      const rows = B.map((b) => ({ fromAge: b.fromAge, amount: (b.amount / 100).toFixed(2) }));
      const el = sheet(`
        <h3>Pocket money by age</h3>
        <form id="bForm"><div id="bRows"></div>
          <button type="button" class="ghost small-btn" id="bAdd">+ Add an age band</button>
          <p class="muted small">Each amount starts on that birthday. Changes apply from the next ${DAYS[state.payday]}; past weeks stay as they were.</p>
          <button class="primary" type="submit">Save</button>
          <button class="ghost" type="button" id="bCancel">Cancel</button>
        </form>`);
      const draw = () => {
        el.querySelector("#bRows").innerHTML = rows.map((r, i) => `<div class="stage band-row">
          <span>From age</span><input data-i="${i}" data-k="fromAge" inputmode="numeric" value="${r.fromAge}">
          <div class="money"><input data-i="${i}" data-k="amount" inputmode="decimal" value="${r.amount}"></div>
          ${rows.length > 1 ? `<button type="button" class="x" data-del="${i}">✕</button>` : "<i></i>"}</div>`).join("");
        el.querySelectorAll("#bRows input").forEach((inp) => inp.oninput = () => { rows[inp.dataset.i][inp.dataset.k] = inp.value; });
        el.querySelectorAll("#bRows [data-del]").forEach((b) => b.onclick = () => { rows.splice(+b.dataset.del, 1); draw(); });
      };
      draw();
      el.querySelector("#bAdd").onclick = () => { rows.push({ fromAge: "", amount: "" }); draw(); };
      el.querySelector("#bCancel").onclick = closeSheet;
      el.querySelector("#bForm").onsubmit = (e) => { e.preventDefault(); op({ op: "setAgeBands", bands: rows.map((r) => ({ fromAge: r.fromAge, amount: toPence(r.amount) })) }, "Schedule saved"); };
    });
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
    const fixedType = t.type === "allowance" || t.type === "loan";
    const el = sheet(`
      <h3>Edit entry</h3>
      <form id="txForm">
        ${fixedType ? "" : `<div class="seg">
          <button type="button" data-type="spend" class="${t.type === "spend" ? "on" : ""}">Spend</button>
          <button type="button" data-type="topup" class="${t.type === "topup" ? "on" : ""}">Add money</button></div>`}
        <label class="field"><span>Description</span><input id="eDesc" value="${esc(t.desc)}" maxlength="80"></label>
        <div class="row">
          <label class="field"><span>Amount</span><div class="money"><input id="eAmt" inputmode="decimal" value="${(Math.abs(t.amount) / 100).toFixed(2)}"></div></label>
          <label class="field"><span>Date</span><input id="eDate" type="date" value="${t.date}"></label>
        </div>
        ${t.type === "loan" ? `<p class="muted small">Changing or deleting this also changes what's left on the loan.</p>` : ""}
        <button class="primary" type="submit">Save</button>
        <button class="danger" type="button" id="eDel">Delete entry</button>
        <button class="ghost" type="button" id="eCancel">Cancel</button>
      </form>`, c.color);
    let type = t.type;
    el.querySelectorAll(".seg button").forEach((b) => b.onclick = () => { type = b.dataset.type; el.querySelectorAll(".seg button").forEach((x) => x.classList.toggle("on", x === b)); });
    el.querySelector("#eCancel").onclick = closeSheet;
    el.querySelector("#eDel").onclick = () => { if (confirm("Delete this entry?")) op({ op: "deleteTxn", id: t.id }, "Deleted"); };
    el.querySelector("#txForm").onsubmit = (e) => {
      e.preventDefault();
      const amount = toPence(el.querySelector("#eAmt").value);
      if (!(amount > 0)) return toast("Enter an amount");
      op({ op: "editTxn", id: t.id, type, amount, desc: el.querySelector("#eDesc").value, date: el.querySelector("#eDate").value }, "Saved");
    };
  }

  // ---------- admin page for one child ----------
  function renderAdmin(c) {
    const li = c.loan && loanInfo(c.loan);
    const rs = rates(c);
    const today = todayISO();
    const currentFrom = rs.filter((r) => r.from <= today).pop()?.from;
    $app.innerHTML = `
      <div class="topbar"><a class="back" href="#/child/${encodeURIComponent(c.id)}">‹ Back</a><a class="pill-btn" href="#/">⌂ Home</a></div>
      <h2 class="page-title">${esc(c.name)} · Admin</h2>

      <section class="panel" style="--c:${c.color}">
        <h3>Pocket money</h3>
        <form id="bdayForm" class="row bday">
          <label class="field"><span>Birthday</span><input id="bday" type="date" value="${c.birthday || ""}"></label>
          <button class="ghost" type="submit">Save</button>
        </form>
        <label class="check"><input type="checkbox" id="ageMode" ${c.ageBased ? "checked" : ""} ${c.birthday ? "" : "disabled"}> Follow the age schedule</label>
        ${c.ageBased ? (() => {
          const nc = nextChange(c);
          return `<div class="age-now"><div><b>${gbp(rateOn(c, nextPayday()))}</b> a week</div><div class="muted small">Age ${ageOn(c.birthday, todayISO())} now${nc ? ` · rises to <b>${gbp(nc.amount)}</b> on ${longDate(nc.date)} (age ${nc.age})` : ""}</div></div>
            <p class="muted small">Goes up automatically on birthdays. <a href="#/guide">See the schedule</a>.</p>`;
        })() : `
        <ul class="rates">
          ${rs.map((r) => `<li class="${r.from === currentFrom ? "now" : r.from < today ? "past" : ""}">
            <span>${r.from === "2000-01-01" ? "From the start" : r.from <= today ? `From ${fmtDate(r.from, { year: "numeric" })}` : `From ${longDate(r.from)}`}</span>
            <b>${gbp(r.amount)} / week</b>
            ${r.from === currentFrom ? `<em>Now</em>` : rs.length > 1 ? `<button class="x" data-from="${r.from}" aria-label="Remove">✕</button>` : "<em></em>"}
          </li>`).join("")}
        </ul>
        <form id="rateForm">
          <div class="row">
            <label class="field"><span>New weekly amount</span><div class="money"><input id="rAmt" inputmode="decimal" placeholder="0.00" required></div></label>
            <label class="field"><span>Starting</span><input id="rFrom" type="date" value="${nextPayday()}" min="${addDays(today, 1)}" required></label>
          </div>
          <button class="primary" type="submit">Set amount</button>
        </form>
        <p class="muted small">Custom amount instead of the age schedule. Past weeks never change.</p>`}
      </section>

      <section class="panel" style="--c:${c.color}">
        <h3>Loan</h3>
        ${li ? `
          <div class="loan-top"><div><b>${gbp(li.remaining)}</b> <span class="muted">left of ${gbp(c.loan.principal)}</span></div><div class="muted small">${li.done} of ${li.total} weekly repayments made</div></div>
          <div class="bar" style="margin-bottom:12px"><i style="width:${Math.min(100, Math.round((li.paid / c.loan.principal) * 100))}%"></i></div>
          <p class="muted small" style="margin-top:0">${c.loan.note ? `<b>${esc(c.loan.note)}</b> · ` : ""}${c.loan.borrowed ? `Borrowed ${fmtDate(c.loan.borrowed, { year: "numeric" })}. ` : ""}Term: ${c.loan.stages.map((s) => `${s.count} weeks at ${gbp(s.amount)}`).join(", then ")}, then the rest as a balloon. First repayment ${longDate(c.loan.start)}.</p>
          <button class="ghost" id="editLoan">Edit loan / repayment terms</button>
          ${li.remaining > 0 ? `<button class="ghost" id="extraPay">Record an extra payment</button>` : ""}
          <button class="danger" id="delLoan">Remove loan</button>`
        : `<p class="muted small" style="margin-top:0">No loan. Set one up and the weekly repayment comes out of pocket money automatically.</p>
          <button class="ghost" id="newLoan">+ Add a loan</button>`}
      </section>

      <section class="panel" style="--c:${c.color}">
        <h3>Name & photo</h3>
        <div class="photo-pick">${avatar(c)}<label>Change photo<input type="file" accept="image/*" id="cPhoto"></label></div>
        <form id="nameForm">
          <label class="field"><span>Name</span><input id="cName" value="${esc(c.name)}" maxlength="30"></label>
          <button class="ghost" type="submit">Save name</button>
        </form>
      </section>`;

    document.getElementById("bdayForm").onsubmit = (e) => { e.preventDefault(); op({ op: "setPayMode", childId: c.id, birthday: document.getElementById("bday").value }, "Birthday saved"); };
    document.getElementById("ageMode").onchange = (e) => op({ op: "setPayMode", childId: c.id, ageBased: e.target.checked }, e.target.checked ? "Now on the age schedule" : "Now on a custom amount");
    document.getElementById("rateForm")?.addEventListener("submit", (e) => {
      e.preventDefault();
      const amount = toPence(document.getElementById("rAmt").value);
      if (!(amount >= 0)) return toast("Check the amount");
      const from = document.getElementById("rFrom").value;
      op({ op: "addRate", childId: c.id, amount, from }, `${gbp(amount)} a week from ${fmtDate(from)}`);
    });
    $app.querySelectorAll(".rates .x").forEach((b) => b.onclick = () => { if (confirm("Remove this amount?")) op({ op: "deleteRate", childId: c.id, from: b.dataset.from }, "Removed"); });
    document.getElementById("nameForm").onsubmit = (e) => { e.preventDefault(); op({ op: "updateChild", id: c.id, name: document.getElementById("cName").value }, "Saved"); };
    document.getElementById("cPhoto").onchange = (e) => uploadPhoto(e.target.files[0], c.id, 700, true);
    document.getElementById("newLoan")?.addEventListener("click", () => loanSheet(c, false));
    document.getElementById("editLoan")?.addEventListener("click", () => loanSheet(c, true));
    document.getElementById("delLoan")?.addEventListener("click", () => { if (confirm("Remove this loan? Past repayments stay in the history.")) op({ op: "deleteLoan", childId: c.id }, "Loan removed"); });
    document.getElementById("extraPay")?.addEventListener("click", () => extraPaySheet(c));
  }

  // count paydays from a date up to today (repayments that fell due before the app)
  const paydaysSince = (start) => { let n = 0; for (let d = start; d <= todayISO(); d = addDays(d, 1)) if (new Date(d + "T12:00:00Z").getUTCDay() === state.payday) n++; return n; };

  // Loan form. Simple: amount + how many weeks (equal weekly repayments).
  // Advanced: several repayment stages, with anything left over taken as a balloon.
  function loanSheet(c, editing) {
    const L = editing ? c.loan : null;
    const prePaid = L ? L.payments.filter((p) => p.scheduled && !p.txnId).length : 0;
    let advanced = !!L && (L.stages.length > 1 || L.stages[0].count * L.stages[0].amount < L.principal);
    const stages = L ? L.stages.map((st) => ({ count: String(st.count), amount: (st.amount / 100).toFixed(2) })) : [{ count: "", amount: "" }];
    const el = sheet(`
      <h3>${L ? "Edit loan" : `New loan for ${esc(c.name)}`}</h3>
      <form id="loanForm">
        <div class="row">
          <label class="field"><span>Amount borrowed</span><div class="money"><input id="lAmt" inputmode="decimal" placeholder="100.00" required value="${L ? (L.principal / 100).toFixed(2) : ""}"></div></label>
          <label class="field simple-only"><span>Pay back over</span><div class="weeks"><input id="lWeeks" inputmode="numeric" placeholder="10" value="${L && !advanced ? L.stages[0].count : ""}"><b>weeks</b></div></label>
        </div>
        <label class="field"><span>What's it for? (optional)</span><input id="lNote" maxlength="60" placeholder="e.g. New phone" value="${esc(L?.note || "")}"></label>
        <label class="field"><span>First repayment (taken from pocket money each ${DAYS[state.payday]})</span><input id="lStart" type="date" value="${L?.start || nextPayday()}" required></label>
        <div class="adv-only">
          <label class="field"><span>Date borrowed</span><input id="lBorrowed" type="date" value="${L?.borrowed || todayISO()}"></label>
          <div class="field"><span>Repayment stages</span><div id="stages"></div>
            <button type="button" class="ghost small-btn" id="addStage">+ Add another stage</button></div>
          <label class="field"><span>Repayments already made before the app</span><input id="lPaid" inputmode="numeric" value="${prePaid}"></label>
        </div>
        <div class="preview" id="lPreview"></div>
        <button type="button" class="linkish" id="toggleAdv"></button>
        <button class="primary" type="submit">${L ? "Save loan" : "Add loan"}</button>
        <button class="ghost" type="button" id="lCancel">Cancel</button>
      </form>`, c.color);

    const $ = (q) => el.querySelector(q);
    let paidTouched = !!L;
    const pastPaydays = (start) => (start && start <= todayISO() ? paydaysSince(start) : 0);
    const drawStages = () => {
      $("#stages").innerHTML = stages.map((st, i) => `
        <div class="stage">
          <span class="stage-n">${i + 1}</span>
          <input data-i="${i}" data-k="count" inputmode="numeric" placeholder="weeks" value="${st.count}">
          <span>weeks at</span>
          <div class="money"><input data-i="${i}" data-k="amount" inputmode="decimal" placeholder="0.00" value="${st.amount}"></div>
          ${stages.length > 1 ? `<button type="button" class="x" data-del="${i}">✕</button>` : `<i></i>`}
        </div>`).join("");
      $("#stages").querySelectorAll("input").forEach((inp) => inp.addEventListener("input", () => { stages[inp.dataset.i][inp.dataset.k] = inp.value; preview(); }));
      $("#stages").querySelectorAll("[data-del]").forEach((b) => b.onclick = () => { stages.splice(+b.dataset.del, 1); drawStages(); preview(); });
    };
    const setMode = () => {
      el.querySelectorAll(".adv-only").forEach((x) => x.classList.toggle("hidden", !advanced));
      el.querySelectorAll(".simple-only").forEach((x) => x.classList.toggle("hidden", advanced));
      $("#toggleAdv").textContent = advanced ? "← Simple: equal weekly repayments" : "Advanced: different stages or a balloon payment";
      preview();
    };
    const read = () => {
      const principal = toPence($("#lAmt").value);
      const start = $("#lStart").value;
      if (!advanced) {
        const weeks = parseInt($("#lWeeks").value, 10);
        const per = principal > 0 && weeks > 0 ? Math.ceil(principal / weeks) : 0;
        return { principal, start, note: $("#lNote").value, borrowed: L?.borrowed || todayISO(), stages: per ? [{ count: weeks, amount: per }] : [], paidCount: L ? prePaid : pastPaydays(start) };
      }
      return {
        principal, start, note: $("#lNote").value, borrowed: $("#lBorrowed").value,
        stages: stages.map((st) => ({ count: parseInt(st.count, 10), amount: toPence(st.amount) })).filter((st) => st.count > 0 && st.amount > 0),
        paidCount: parseInt($("#lPaid").value, 10) || 0,
      };
    };
    const preview = () => {
      if (advanced && !paidTouched) $("#lPaid").value = pastPaydays($("#lStart").value);
      const d = read(); const $p = $("#lPreview");
      if (!(d.principal > 0) || !d.stages.length || !d.start) { $p.innerHTML = `<span class="muted">${advanced ? "Fill in the amount and at least one stage." : "Enter the amount and how many weeks."}</span>`; return; }
      let day = d.start; while (new Date(day + "T12:00:00Z").getUTCDay() !== state.payday) day = addDays(day, 1);
      const weeks = d.stages.reduce((s, x) => s + x.count, 0);
      const covered = d.stages.reduce((s, x) => s + x.count * x.amount, 0);
      const balloon = d.principal - covered;
      const lastWeekly = addDays(day, 7 * (weeks - 1));
      if (!advanced) {
        const per = d.stages[0].amount, last = d.principal - per * (weeks - 1);
        $p.innerHTML = `<b>${gbp(per)} a week</b> for ${weeks} weeks, ${longDate(day)} to ${longDate(lastWeekly)}${last !== per ? `<br><span class="muted">Last payment ${gbp(last)} to make it exact.</span>` : ""}`;
      } else {
        $p.innerHTML = balloon > 0
          ? `${weeks} weekly repayments (${gbp(covered)}), ending ${longDate(lastWeekly)}<br><b>Balloon: ${gbp(balloon)} on ${longDate(addDays(lastWeekly, 7))}</b>`
          : `${weeks} weekly repayments ending ${longDate(lastWeekly)} — no balloon.`;
      }
      if (d.paidCount) $p.innerHTML += `<br><span class="muted">${d.paidCount} repayment${d.paidCount > 1 ? "s" : ""} counted as already paid.</span>`;
    };
    drawStages(); setMode();
    $("#lPaid").addEventListener("input", () => { paidTouched = true; preview(); });
    ["#lAmt", "#lWeeks", "#lStart"].forEach((id) => { $(id).addEventListener("input", preview); $(id).addEventListener("change", preview); });
    $("#addStage").onclick = () => { stages.push({ count: "", amount: "" }); drawStages(); preview(); };
    $("#toggleAdv").onclick = () => {
      advanced = !advanced;
      // carry the simple plan into the stage editor
      if (advanced && $("#lWeeks").value && !stages[0].count) { const d0 = { principal: toPence($("#lAmt").value), weeks: parseInt($("#lWeeks").value, 10) };
        if (d0.principal > 0 && d0.weeks > 0) { stages[0] = { count: String(d0.weeks), amount: (Math.ceil(d0.principal / d0.weeks) / 100).toFixed(2) }; drawStages(); } }
      setMode();
    };
    $("#lCancel").onclick = closeSheet;
    $("#loanForm").onsubmit = (e) => {
      e.preventDefault();
      const d = read();
      if (!(d.principal > 0)) return toast("Enter the amount borrowed");
      if (!d.stages.length) return toast(advanced ? "Add at least one repayment stage" : "How many weeks to pay it back?");
      op({ op: "setLoan", childId: c.id, ...d, keepPayments: !!L }, L ? "Loan updated" : `Loan added for ${c.name}`);
    };
  }

  function extraPaySheet(c) {
    const el = sheet(`
      <h3>Extra loan payment</h3>
      <form id="xForm">
        <div class="row">
          <label class="field"><span>Amount</span><div class="money"><input id="xAmt" inputmode="decimal" required></div></label>
          <label class="field"><span>Date</span><input id="xDate" type="date" value="${todayISO()}" required></label>
        </div>
        <label class="check"><input type="checkbox" id="xBal" checked> Take it out of ${esc(c.name)}'s pocket money balance</label>
        <p class="muted small">Untick if it was paid some other way (e.g. birthday cash handed over). Extra payments make the balloon smaller.</p>
        <button class="primary" type="submit">Record payment</button>
        <button class="ghost" type="button" id="xCancel">Cancel</button>
      </form>`, c.color);
    el.querySelector("#xCancel").onclick = closeSheet;
    el.querySelector("#xForm").onsubmit = (e) => {
      e.preventDefault();
      const amount = toPence(el.querySelector("#xAmt").value);
      if (!(amount > 0)) return toast("Enter an amount");
      op({ op: "loanPayment", childId: c.id, amount, date: el.querySelector("#xDate").value, fromBalance: el.querySelector("#xBal").checked }, `${gbp(amount)} paid off the loan`);
    };
  }

  // ---------- settings ----------

  function renderSettings() {
    const who = getWho();
    $app.innerHTML = `
      <div class="topbar"><a class="back" href="#/">‹ Home</a></div>
      <h2 class="page-title">Settings</h2>

      <section class="panel">
        <h3>Children</h3>
        <ul class="admin-links">${sorted().map((c) => `<li><a href="#/admin/${encodeURIComponent(c.id)}" style="--c:${c.color}">${avatar(c)}<span><b>${esc(c.name)}</b><em>${rateLine(c)}</em></span><i>›</i></a></li>`).join("")}</ul>
      </section>

      <section class="panel">
        <h3>Pay day</h3>
        <label class="field"><span>Pocket money goes in every</span>
          <select id="payday">${DAYS.map((d, i) => `<option value="${i}" ${i === state.payday ? "selected" : ""}>${d}</option>`).join("")}</select></label>
      </section>

      <section class="panel">
        <h3>This phone</h3>
        <p class="muted small" style="margin-top:0">Signed in as ${esc(state.myName)}. Anything you add is marked with your name.</p>
        <button class="ghost" id="signout">Switch user</button>
      </section>`;

    document.getElementById("payday").onchange = (e) => op({ op: "settings", payday: Number(e.target.value) }, "Pay day updated");
    document.getElementById("signout").onclick = switchUser;
  }

  // ---------- photos ----------
  async function uploadPhoto(file, id, maxSide, square) {
    if (!file) return;
    toast("Uploading photo…");
    try {
      const img = await new Promise((resolve, reject) => { const i = new Image(); i.onload = () => resolve(i); i.onerror = () => reject(new Error("Couldn't read that photo")); i.src = URL.createObjectURL(file); });
      let sx = 0, sy = 0, sw = img.width, sh = img.height;
      if (square) { const s = Math.min(sw, sh); sx = (sw - s) / 2; sy = (sh - s) / 2; sw = sh = s; }
      const scale = Math.min(1, maxSide / Math.max(sw, sh));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(sw * scale); canvas.height = Math.round(sh * scale);
      canvas.getContext("2d").drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
      state = await api("photo/" + encodeURIComponent(id), { method: "PUT", body: JSON.stringify({ dataUrl: canvas.toDataURL("image/jpeg", 0.85) }) });
      closeSheet(); render(); toast("Photo updated");
    } catch (e) { toast(e.message || "Couldn't use that photo"); }
  }

  const ICON_COG = `<svg viewBox="0 0 24 24" fill="none" stroke="#2b2521" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`;
  const ICON_SLIDERS = `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/></svg>`;

  // ---------- live updates: refresh every 15s and whenever the app comes back to the front ----------
  setInterval(() => { if (signedIn() && document.visibilityState === "visible") load(true); }, 15000);
  document.addEventListener("visibilitychange", () => { if (signedIn() && document.visibilityState === "visible") load(true); });

  render();
  if (signedIn()) load();
})();
