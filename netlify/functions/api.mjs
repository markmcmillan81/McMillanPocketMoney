// McMillan Pocket Money — the app's tiny backend.
// Everything (children, pocket money rates, loans, entries) lives in one JSON record in Netlify Blobs;
// photos are stored separately.
// Mum and Dad sign in with the family PIN (FAMILY_KEY in Netlify) and can change anything; every change is marked with who did it.
// Each child has their own PIN (PIN_OLIVIA / PIN_ALICE / PIN_MAGGIE in Netlify) and sees only their own page, read-only.
import { getStore } from "@netlify/blobs";
import { createHash } from "node:crypto";

const STATE_KEY = "state";
const COLORS = ["#e8664a", "#2a9d8f", "#7b5ea7", "#e9a23b", "#3a7bd5"];
const EPOCH = "2000-01-01";
const DEFAULT_RULES = {
  values: ["Be Kind", "Work Hard and Always do Your Best", "Stick to Commitments Made"],
  rules: ["No Devices at Table", "No Shouting (or Swearing) - Parents Too!", "Dirty Dishes on the Side After Meals", "Shoes Neatly Away", "Tidy Room for Cleaners"],
};
// Weekly pocket money by age — each band starts on that birthday
const DEFAULT_AGE_BANDS = [
  { fromAge: 7, amount: 500 }, { fromAge: 10, amount: 750 }, { fromAge: 13, amount: 1000 }, { fromAge: 15, amount: 1250 }, { fromAge: 17, amount: 1500 },
];
const BIRTHDAYS = { olivia: "2013-01-07", alice: "2014-06-19", maggie: "2019-01-23" };
const DEFAULT_GUIDE = {
  kidsPay: ["Sweets and treats", "Outings and café trips with friends", "Toys, games and hobbies", "Treats and extras for yourself", "Phone upgrades and extras", "Upgrades and favourites — fancy skincare, make-up and accessories"],
  parentsPay: ["Clothes and shoes — essentials plus some nice ones", "Basic toiletries, skincare and make-up", "School and sports kit", "Basic phone contract", "Family days out", "Getting to school and activities"],
  ideas: ["Presents for family at birthdays and Christmas — always welcome, never a must", "Save a little each week — 20% is a good start", "Saving up for something bigger is worth it", "When it's gone, it's gone — no top-ups"],
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });
const hashPin = (pin) => createHash("sha256").update("mcmillan-pocket-money:" + pin).digest("hex");

// ---- dates (all in UK time, as YYYY-MM-DD strings) ----
const todayUK = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (iso) => new Date(iso + "T12:00:00Z").getUTCDay();
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + "T12:00:00Z"));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

// ---- pocket money: by age (default) or a custom list of {from, amount} ----
const ageOn = (birthday, d) => { const [by, bm, bd] = birthday.split("-").map(Number); const [y, m, dd] = d.split("-").map(Number); return y - by - (m < bm || (m === bm && dd < bd) ? 1 : 0); };
const bandAmount = (bands, age) => [...bands].sort((a, b) => a.fromAge - b.fromAge).filter((b) => b.fromAge <= age).pop()?.amount || 0;
function rateOn(c, d, state) {
  if (c.ageBased && c.birthday && (!c.ageFrom || d >= c.ageFrom)) return bandAmount(state?.ageBands || DEFAULT_AGE_BANDS, ageOn(c.birthday, d));
  return [...(c.rates || [])].sort((a, b) => a.from.localeCompare(b.from)).filter((r) => r.from <= d).pop()?.amount || 0;
}

// One-off upgrades to saved data as the app gains features
function migrate(state) {
  let changed = false;
  if (!state.ageBands) { state.ageBands = DEFAULT_AGE_BANDS; changed = true; }
  if (!state.guide) { state.guide = DEFAULT_GUIDE; changed = true; }
  if ((state.migrations || 0) < 1) {
    // Dec 2026: birthdays added and everyone moved onto the age schedule
    const tomorrow = addDays(todayUK(), 1); // paydays already due stay at the old amounts
    for (const c of state.children) if (BIRTHDAYS[c.id] && !c.birthday) { c.birthday = BIRTHDAYS[c.id]; c.ageBased = true; c.ageFrom = tomorrow; }
    if (state.rules) state.rules.rules = state.rules.rules.map((r) => (r.trim().toLowerCase() === "dishes away" ? "Dirty Dishes on the Side After Meals" : r));
    state.migrations = 1; changed = true;
  }
  if (state.migrations < 2 && state.guide) {
    // Dec 2026: clothes covered by Mum & Dad; kids pay for upgrades beyond the basics
    const g = state.guide;
    g.kidsPay = g.kidsPay.filter((x) => x !== "Non-essential clothes").map((x) => (x === "Make-up and accessories" ? "Upgrades and favourites — fancy skincare, make-up and accessories" : x));
    g.parentsPay = g.parentsPay.map((x) => (x === "Essential clothes and shoes" ? "Clothes and shoes — essentials plus some nice ones" : x));
    if (!g.parentsPay.some((x) => /toiletries|skincare/i.test(x))) g.parentsPay.splice(1, 0, "Basic toiletries, skincare and make-up");
    state.migrations = 2; changed = true;
  }
  return changed;
}

// ---- loans: fixed weekly instalments in stages, then whatever is left is the balloon payment ----
const loanPaid = (L) => L.payments.reduce((s, p) => s + p.amount, 0);
const loanInstalments = (L) => L.stages.reduce((s, x) => s + x.count, 0);
function instalment(L, n, remaining) {
  let i = n;
  for (const st of L.stages) { if (i < st.count) return Math.min(st.amount, remaining); i -= st.count; }
  return remaining; // balloon
}
// How many paydays from the first repayment up to today (used for loans that started before the app)
function paydaysSince(start, payday, today = todayUK()) {
  let n = 0;
  for (let d = start; d <= today; d = addDays(d, 1)) if (weekday(d) === payday) n++;
  return n;
}
function buildLoan({ principal, start, stages, paidCount = 0, note = "", borrowed = "", keep = [] }) {
  const L = { principal, start, stages, note, borrowed, payments: [], createdAt: Date.now() };
  for (let n = 0; n < paidCount; n++) {
    const rem = principal - loanPaid(L); if (rem <= 0) break;
    L.payments.push({ date: addDays(start, 7 * n), amount: instalment(L, n, rem), scheduled: true, txnId: null, note: "Paid before the app" });
  }
  L.payments.push(...keep); // repayments already recorded in the app stay as they were
  return L;
}

// ---- the starting position (used the first time the app runs) ----
function fresh() {
  const today = todayUK();
  const kid = (i, name, rates, extra = {}) => ({ id: name.toLowerCase(), name, color: COLORS[i], photoV: 0, paidThrough: today, order: i, rates, birthday: BIRTHDAYS[name.toLowerCase()], ageBased: true, ...extra });
  const children = [
    // Olivia: £13 a week; borrowed £100 — £6 a week for 10 weeks from the first Saturday after 1 Oct 2026, then £1 a week for 16 weeks, then the balloon.
    // Repayments that fell due before the app started are counted as already paid.
    kid(0, "Olivia", [{ from: EPOCH, amount: 1300 }], {
      loan: buildLoan({ principal: 10000, borrowed: "2026-10-01", start: "2026-10-03", stages: [{ count: 10, amount: 600 }, { count: 16, amount: 100 }], paidCount: paydaysSince("2026-10-03", 6, today) }),
    }),
    kid(1, "Alice", [{ from: EPOCH, amount: 800 }, { from: "2027-06-19", amount: 1300 }]),
    kid(2, "Maggie", [{ from: EPOCH, amount: 500 }]),
  ];
  const opening = { olivia: 1000, alice: 3000, maggie: 1000 };
  const txns = children.map((c) => ({ id: uid(), childId: c.id, date: today, desc: "Opening balance", amount: opening[c.id], type: "topup", by: "Setup", at: Date.now() }));
  return { payday: 6, children, txns, familyPhotoV: 0, rules: DEFAULT_RULES, ageBands: DEFAULT_AGE_BANDS, guide: DEFAULT_GUIDE, migrations: 2 };
}

// Add any weekly pocket money (and loan repayments) that have fallen due since we last looked.
function catchUp(state) {
  const today = todayUK();
  let changed = false;
  for (const c of state.children) {
    let d = c.paidThrough || today;
    let guard = 0;
    while (d < today && guard++ < 800) {
      d = addDays(d, 1);
      if (weekday(d) !== state.payday) continue;
      const rate = rateOn(c, d, state);
      if (rate > 0) state.txns.push({ id: uid(), childId: c.id, date: d, desc: "Pocket money", amount: rate, type: "allowance", by: "Auto", at: Date.now() });
      const L = c.loan;
      if (L && d >= L.start) {
        const rem = L.principal - loanPaid(L);
        if (rem > 0) {
          const n = L.payments.filter((p) => p.scheduled).length;
          const total = loanInstalments(L);
          const amt = instalment(L, n, rem);
          const id = uid();
          state.txns.push({ id, childId: c.id, date: d, desc: n >= total ? "Loan balloon payment" : `Loan repayment ${n + 1} of ${total}`, amount: -amt, type: "loan", by: "Auto", at: Date.now() + 1 });
          L.payments.push({ date: d, amount: amt, scheduled: true, txnId: id });
        }
      }
    }
    if (c.paidThrough !== today) { c.paidThrough = today; changed = true; }
  }
  return changed;
}

const cleanMoney = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && Math.abs(n) <= 10_000_000 ? n : null; };
const cleanText = (s, max = 80) => String(s ?? "").trim().slice(0, max);

function applyOp(state, body, ctx) {
  const child = (id) => { const c = state.children.find((x) => x.id === id); if (!c) throw new Error("Unknown child"); return c; };
  const positive = (v, what = "an amount") => { const n = cleanMoney(v); if (!n || n <= 0) throw new Error("Enter " + what); return n; };
  const date = (v) => { if (!isDate(v)) throw new Error("Pick a date"); return v; };
  switch (body.op) {
    case "addTxn": {
      const c = child(body.childId);
      const amount = positive(body.amount);
      const type = body.type === "topup" ? "topup" : "spend";
      state.txns.push({
        id: uid(), childId: c.id, date: date(body.date), desc: cleanText(body.desc) || (type === "spend" ? "Spend" : "Money added"),
        amount: type === "spend" ? -amount : amount, type, by: cleanText(body.by, 30), at: Date.now(),
      });
      return;
    }
    case "editTxn": {
      const t = state.txns.find((x) => x.id === body.id); if (!t) throw new Error("Entry not found");
      const amount = positive(body.amount);
      const type = ["allowance", "loan"].includes(t.type) ? t.type : body.type === "topup" ? "topup" : "spend";
      Object.assign(t, { date: date(body.date), desc: cleanText(body.desc) || t.desc, type, amount: type === "spend" || type === "loan" ? -amount : amount, editedBy: cleanText(body.by, 30), editedAt: Date.now() });
      if (type === "loan") {
        const p = state.children.find((c) => c.id === t.childId)?.loan?.payments.find((x) => x.txnId === t.id);
        if (p) Object.assign(p, { amount, date: t.date });
      }
      return;
    }
    case "deleteTxn": {
      const i = state.txns.findIndex((x) => x.id === body.id); if (i < 0) throw new Error("Entry not found");
      const [t] = state.txns.splice(i, 1);
      const L = state.children.find((c) => c.id === t.childId)?.loan;
      if (L) L.payments = L.payments.filter((p) => p.txnId !== t.id);
      return;
    }
    case "updateChild": {
      const c = child(body.id);
      if (body.name !== undefined) c.name = cleanText(body.name, 30) || c.name;
      if (body.color && /^#[0-9a-f]{6}$/i.test(body.color)) c.color = body.color;
      if (body.pin !== undefined) {
        const pin = String(body.pin).trim();
        if (!pin) { delete c.pinHash; return; }
        if (pin.length < 4) throw new Error("PIN needs at least 4 characters");
        if (pin === ctx.familyKey) throw new Error("Use a different PIN from the parents' one");
        const h = hashPin(pin);
        if (state.children.some((x) => x.id !== c.id && x.pinHash === h)) throw new Error("Another child already has that PIN");
        c.pinHash = h;
      }
      return;
    }
    case "addRate": {
      const c = child(body.childId);
      const amount = cleanMoney(body.amount); if (amount === null || amount < 0) throw new Error("Check the amount");
      const from = date(body.from);
      c.rates = (c.rates || []).filter((r) => r.from !== from);
      c.rates.push({ from, amount });
      c.rates.sort((a, b) => a.from.localeCompare(b.from));
      return;
    }
    case "deleteRate": {
      const c = child(body.childId);
      if ((c.rates || []).length <= 1) throw new Error("Keep at least one amount");
      c.rates = c.rates.filter((r) => r.from !== body.from);
      if (!c.rates.some((r) => r.from <= todayUK())) c.rates[0].from = EPOCH;
      return;
    }
    case "setLoan": {
      const c = child(body.childId);
      const principal = positive(body.principal, "the amount borrowed");
      const stages = (body.stages || []).map((s) => ({ count: Math.round(Number(s.count)), amount: cleanMoney(s.amount) }))
        .filter((s) => s.count > 0 && s.amount > 0);
      if (!stages.length) throw new Error("Add at least one repayment stage");
      if (stages.length > 10) throw new Error("Too many stages");
      const paidCount = Math.max(0, Math.min(520, Math.round(Number(body.paidCount) || 0)));
      // when editing, keep repayments already taken in the app (and extra payments); rebuild only the pre-app ones
      const keep = body.keepPayments && c.loan ? c.loan.payments.filter((p) => p.txnId || !p.scheduled) : [];
      const borrowed = isDate(body.borrowed) ? body.borrowed : "";
      c.loan = buildLoan({ principal, start: date(body.start), stages, paidCount, note: cleanText(body.note, 60), borrowed, keep });
      if (loanPaid(c.loan) > principal) throw new Error("Repayments already made are more than the loan");
      return;
    }
    case "loanPayment": {
      const c = child(body.childId); const L = c.loan; if (!L) throw new Error("No loan");
      const rem = L.principal - loanPaid(L);
      const amount = positive(body.amount); if (amount > rem) throw new Error("That's more than is left on the loan");
      const p = { date: date(body.date), amount, scheduled: false, txnId: null, note: cleanText(body.desc) || "Extra payment" };
      if (body.fromBalance) {
        p.txnId = uid();
        state.txns.push({ id: p.txnId, childId: c.id, date: p.date, desc: "Extra loan payment", amount: -amount, type: "loan", by: cleanText(body.by, 30), at: Date.now() });
      }
      L.payments.push(p);
      return;
    }
    case "deleteLoan": {
      delete child(body.childId).loan;
      return;
    }
    case "addChild": {
      const name = cleanText(body.name, 30); if (!name) throw new Error("Enter a name");
      state.children.push({ id: uid(), name, color: COLORS[state.children.length % COLORS.length], photoV: 0, paidThrough: todayUK(), order: state.children.length, rates: [{ from: EPOCH, amount: Math.max(0, cleanMoney(body.weekly) || 0) }] });
      return;
    }
    case "setPayMode": {
      const c = child(body.childId);
      if (body.birthday !== undefined) { if (body.birthday && !isDate(body.birthday)) throw new Error("Check the birthday"); c.birthday = body.birthday || undefined; }
      if (body.ageBased !== undefined) {
        if (body.ageBased && !c.birthday) throw new Error("Add a birthday first");
        if (!!body.ageBased !== !!c.ageBased) {
          const tomorrow = addDays(todayUK(), 1);
          if (body.ageBased) c.ageFrom = tomorrow;
          // keep past weeks as they were by ending the age schedule from tomorrow
          else c.rates = [...(c.rates || []).filter((r) => r.from < tomorrow), { from: tomorrow, amount: rateOn(c, tomorrow, state) }];
        }
        c.ageBased = !!body.ageBased;
        // switching to custom: start the custom list from what they get now
        if (!c.ageBased && !(c.rates || []).length) c.rates = [{ from: EPOCH, amount: 0 }];
        if (!c.ageBased) delete c.ageFrom;
      }
      return;
    }
    case "setAgeBands": {
      const bands = (body.bands || []).map((b) => ({ fromAge: Math.round(Number(b.fromAge)), amount: cleanMoney(b.amount) }))
        .filter((b) => b.fromAge >= 0 && b.fromAge <= 25 && b.amount !== null && b.amount >= 0);
      if (!bands.length) throw new Error("Add at least one age band");
      state.ageBands = bands.sort((a, b) => a.fromAge - b.fromAge);
      return;
    }
    case "setGuide": {
      const list = (a) => (Array.isArray(a) ? a : []).map((x) => cleanText(x, 120)).filter(Boolean).slice(0, 20);
      state.guide = { kidsPay: list(body.kidsPay), parentsPay: list(body.parentsPay), ideas: list(body.ideas) };
      return;
    }
    case "setRules": {
      const list = (a) => (Array.isArray(a) ? a : []).map((x) => cleanText(x, 120)).filter(Boolean).slice(0, 20);
      state.rules = { values: list(body.values), rules: list(body.rules) };
      return;
    }
    case "settings": {
      const p = Number(body.payday); if (!(p >= 0 && p <= 6)) throw new Error("Bad payday");
      state.payday = p;
      return;
    }
    default: throw new Error("Unknown action");
  }
}

// Read-modify-write with a conditional save, so two phones saving at once can't overwrite each other.
let queue = Promise.resolve();
function update(store, fn) {
  const run = queue.then(() => updateOnce(store, fn));
  queue = run.catch(() => {});
  return run;
}
async function updateOnce(store, fn) {
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 40 + Math.random() * 120 * attempt));
    const got = await store.getWithMetadata(STATE_KEY, { type: "json" });
    const state = got?.data || fresh();
    const migrated = migrate(state);
    const changed = fn(state);
    if (changed === false && !migrated && got) return state;
    const res = got ? await store.setJSON(STATE_KEY, state, { onlyIfMatch: got.etag }) : await store.setJSON(STATE_KEY, state, { onlyIfNew: true });
    if (res?.modified !== false) return state;
  }
  throw new Error("Busy — please try again");
}

// Parents see the whole family and can change things; each child sees only themselves (and the Family Rules), read-only.
function view(state, who) {
  const strip = ({ pinHash, ...c }) => c;
  const base = { ...state, rules: state.rules || DEFAULT_RULES, guide: state.guide || DEFAULT_GUIDE, ageBands: state.ageBands || DEFAULT_AGE_BANDS, role: who.role, me: who.user, myName: who.name };
  if (who.role === "parent") return { ...base, children: state.children.map(strip) };
  return { ...base, children: state.children.filter((c) => c.id === who.user).map(strip), txns: state.txns.filter((t) => t.childId === who.user) };
}

// ---- sign-in: five people on the front page; Mum and Dad share the family PIN, each child has their own ----
const PARENTS = { dad: "Dad", mum: "Mum" };
const envGet = (k) => (globalThis.Netlify?.env?.get(k) || process.env[k] || "").trim();
const MAX_TRIES = 5, LOCK_MS = 15 * 60 * 1000;
async function signIn(store, user, pin, familyKey) {
  if (!user || !/^[\w-]{1,40}$/.test(user)) return { error: "Pick who you are", status: 401 };
  const failKey = "fails/" + user;
  const fails = (await store.get(failKey, { type: "json" })) || { count: 0, until: 0 };
  if (fails.until > Date.now()) return { error: `Too many wrong PINs — try again in ${Math.ceil((fails.until - Date.now()) / 60000)} min`, status: 429 };
  let who = null;
  if (PARENTS[user]) { if (pin && pin === familyKey) who = { role: "parent", user, name: PARENTS[user] }; }
  else {
    // each child's PIN is a Netlify environment variable: PIN_OLIVIA, PIN_ALICE, PIN_MAGGIE
    const s = await store.get(STATE_KEY, { type: "json" });
    const c = s ? s.children.find((x) => x.id === user) : ["olivia", "alice", "maggie"].includes(user) && { name: user[0].toUpperCase() + user.slice(1) };
    if (!c) return { error: "Pick who you are", status: 401 };
    const kidPin = envGet("PIN_" + user.toUpperCase());
    if (!kidPin) return { error: `${c.name} doesn't have a PIN yet — ask Mum or Dad`, status: 401 };
    if (pin && pin === kidPin) who = { role: "child", user, name: c.name };
  }
  if (who) { if (fails.count) await store.delete(failKey); return { who }; }
  const count = fails.count + 1;
  await store.setJSON(failKey, count >= MAX_TRIES ? { count: 0, until: Date.now() + LOCK_MS } : { count, until: 0 });
  return { error: "Wrong PIN", status: 401 };
}

export default async (req) => {
  const familyKey = globalThis.Netlify?.env?.get("FAMILY_KEY") || process.env.FAMILY_KEY;
  if (!familyKey) return json({ error: "FAMILY_KEY is not set in Netlify environment variables" }, 500);
  const url = new URL(req.url);
  const pin = (req.headers.get("x-pin") || url.searchParams.get("k") || "").trim();
  const user = (req.headers.get("x-user") || url.searchParams.get("u") || "").trim();
  const store = getStore({ name: "pocket-money", consistency: "strong" });

  const auth = await signIn(store, user, pin, familyKey);
  if (!auth.who) return json({ error: auth.error }, auth.status);
  const who = auth.who;

  const [resource, id] = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);
  const parentOnly = () => { if (who.role !== "parent") throw Object.assign(new Error("Only a parent can change things"), { status: 403 }); };

  try {
    if (resource === "auth") return json(who);

    if (resource === "state" && req.method === "GET") {
      const state = await update(store, (s) => catchUp(s));
      return json(view(state, who));
    }

    if (resource === "op" && req.method === "POST") {
      parentOnly();
      const body = await req.json();
      body.by = who.name; // entries are marked with whoever is signed in
      const state = await update(store, (s) => { catchUp(s); applyOp(s, body, { familyKey }); return true; });
      return json(view(state, who));
    }

    if (resource === "photo" && id && /^[\w-]{1,40}$/.test(id)) {
      const pkey = "photo/" + id;
      if (req.method === "GET") {
        if (who.role === "child" && id !== who.user && id !== "family") return new Response("", { status: 403 });
        const blob = await store.get(pkey, { type: "arrayBuffer" });
        if (!blob) return new Response("", { status: 404 });
        return new Response(blob, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=31536000, immutable" } });
      }
      if (req.method === "PUT") {
        parentOnly();
        const { dataUrl } = await req.json();
        const m = /^data:image\/(jpeg|png|webp);base64,(.+)$/.exec(dataUrl || "");
        if (!m) return json({ error: "Bad image" }, 400);
        const bytes = Buffer.from(m[2], "base64");
        if (bytes.length > 3_000_000) return json({ error: "Image too large" }, 400);
        await store.set(pkey, bytes);
        const state = await update(store, (s) => {
          if (id === "family") s.familyPhotoV = Date.now();
          else { const c = s.children.find((x) => x.id === id); if (!c) throw new Error("Unknown child"); c.photoV = Date.now(); }
          return true;
        });
        return json(view(state, who));
      }
    }
    return json({ error: "Not found" }, 404);
  } catch (err) {
    return json({ error: String(err?.message || err) }, err?.status || 400);
  }
};

export const config = { path: "/api/*" };
