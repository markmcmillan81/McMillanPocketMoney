// McMillan Pocket Money — the app's tiny backend.
// Everything (children, weekly amounts, spends) lives in one JSON record in Netlify Blobs;
// photos are stored separately. Every request needs the family key (FAMILY_KEY in Netlify).
import { getStore } from "@netlify/blobs";

const STATE_KEY = "state";
const COLORS = ["#e8664a", "#2a9d8f", "#7b5ea7", "#e9a23b", "#3a7bd5"];

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// ---- dates (all in UK time, as YYYY-MM-DD strings) ----
const todayUK = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London" }).format(new Date());
const addDays = (iso, n) => { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (iso) => new Date(iso + "T12:00:00Z").getUTCDay();
const isDate = (s) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(new Date(s + "T12:00:00Z"));
const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

const fresh = () => {
  const today = todayUK();
  return {
    payday: 6, // Saturday
    children: ["Olivia", "Alice", "Maggie"].map((name, i) => ({
      id: name.toLowerCase(), name, weekly: 0, color: COLORS[i], photoV: 0, paidThrough: today, order: i,
    })),
    txns: [],
    familyPhotoV: 0,
  };
};

// Add any weekly pocket money that has fallen due since we last looked.
function catchUp(state) {
  const today = todayUK();
  let changed = false;
  for (const c of state.children) {
    let d = c.paidThrough || today;
    let guard = 0;
    while (d < today && guard++ < 800) {
      d = addDays(d, 1);
      if (weekday(d) === state.payday && c.weekly > 0) {
        state.txns.push({ id: uid(), childId: c.id, date: d, desc: "Pocket money", amount: c.weekly, type: "allowance", by: "Auto", at: Date.now() });
      }
    }
    if (c.paidThrough !== today) { c.paidThrough = today; changed = true; }
  }
  return changed;
}

const cleanMoney = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && Math.abs(n) <= 10_000_000 ? n : null; };
const cleanText = (s, max = 80) => String(s ?? "").trim().slice(0, max);

function applyOp(state, body) {
  const child = (id) => state.children.find((c) => c.id === id);
  switch (body.op) {
    case "addTxn": {
      const c = child(body.childId); if (!c) throw new Error("Unknown child");
      const amount = cleanMoney(body.amount); if (!amount || amount <= 0) throw new Error("Enter an amount");
      if (!isDate(body.date)) throw new Error("Bad date");
      const type = body.type === "topup" ? "topup" : "spend";
      state.txns.push({
        id: uid(), childId: c.id, date: body.date, desc: cleanText(body.desc) || (type === "spend" ? "Spend" : "Money added"),
        amount: type === "spend" ? -amount : amount, type, by: cleanText(body.by, 30), at: Date.now(),
      });
      return;
    }
    case "editTxn": {
      const t = state.txns.find((x) => x.id === body.id); if (!t) throw new Error("Entry not found");
      const amount = cleanMoney(body.amount); if (!amount || amount <= 0) throw new Error("Enter an amount");
      if (!isDate(body.date)) throw new Error("Bad date");
      const type = t.type === "allowance" ? "allowance" : body.type === "topup" ? "topup" : "spend";
      Object.assign(t, { date: body.date, desc: cleanText(body.desc) || t.desc, type, amount: type === "spend" ? -amount : amount, editedBy: cleanText(body.by, 30), editedAt: Date.now() });
      return;
    }
    case "deleteTxn": {
      const i = state.txns.findIndex((x) => x.id === body.id); if (i < 0) throw new Error("Entry not found");
      state.txns.splice(i, 1);
      return;
    }
    case "updateChild": {
      const c = child(body.id); if (!c) throw new Error("Unknown child");
      if (body.name !== undefined) c.name = cleanText(body.name, 30) || c.name;
      if (body.weekly !== undefined) { const w = cleanMoney(body.weekly); if (w === null || w < 0) throw new Error("Bad weekly amount"); c.weekly = w; }
      if (body.color && /^#[0-9a-f]{6}$/i.test(body.color)) c.color = body.color;
      return;
    }
    case "addChild": {
      const name = cleanText(body.name, 30); if (!name) throw new Error("Enter a name");
      state.children.push({ id: uid(), name, weekly: Math.max(0, cleanMoney(body.weekly) || 0), color: COLORS[state.children.length % COLORS.length], photoV: 0, paidThrough: todayUK(), order: state.children.length });
      return;
    }
    case "removeChild": {
      state.children = state.children.filter((c) => c.id !== body.id);
      state.txns = state.txns.filter((t) => t.childId !== body.id);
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
  // queue saves handled by the same server instance, then rely on the conditional save across instances
  const run = queue.then(() => updateOnce(store, fn));
  queue = run.catch(() => {});
  return run;
}
async function updateOnce(store, fn) {
  for (let attempt = 0; attempt < 8; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 40 + Math.random() * 120 * attempt));
    const got = await store.getWithMetadata(STATE_KEY, { type: "json" });
    const state = got?.data || fresh();
    const changed = fn(state);
    if (changed === false) return state;
    const res = got ? await store.setJSON(STATE_KEY, state, { onlyIfMatch: got.etag }) : await store.setJSON(STATE_KEY, state, { onlyIfNew: true });
    if (res?.modified !== false) return state;
  }
  throw new Error("Busy — please try again");
}

export default async (req) => {
  const key = globalThis.Netlify?.env?.get("FAMILY_KEY") || process.env.FAMILY_KEY;
  if (!key) return json({ error: "FAMILY_KEY is not set in Netlify environment variables" }, 500);
  const url = new URL(req.url);
  const given = req.headers.get("x-family-key") || url.searchParams.get("k");
  if (given !== key) return json({ error: "Wrong family PIN" }, 401);

  const store = getStore({ name: "pocket-money", consistency: "strong" });
  const [resource, id] = url.pathname.replace(/^\/api\/?/, "").split("/").filter(Boolean);

  try {
    if (resource === "auth") return json({ ok: true });

    if (resource === "state" && req.method === "GET") {
      const state = await update(store, (s) => catchUp(s));
      return json(state);
    }

    if (resource === "op" && req.method === "POST") {
      const body = await req.json();
      const state = await update(store, (s) => { catchUp(s); applyOp(s, body); return true; });
      return json(state);
    }

    if (resource === "photo" && id && /^[\w-]{1,40}$/.test(id)) {
      const pkey = "photo/" + id;
      if (req.method === "GET") {
        const blob = await store.get(pkey, { type: "arrayBuffer" });
        if (!blob) return new Response("", { status: 404 });
        return new Response(blob, { headers: { "content-type": "image/jpeg", "cache-control": "private, max-age=31536000, immutable" } });
      }
      if (req.method === "PUT") {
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
        return json(state);
      }
    }
    return json({ error: "Not found" }, 404);
  } catch (err) {
    return json({ error: String(err?.message || err) }, 400);
  }
};

export const config = { path: "/api/*" };
