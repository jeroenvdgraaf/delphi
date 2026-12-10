// Delphi: the rules shared by the server and the pages. No I/O.
// A questionnaire is a JSON file (questions/round<N>.json). An answer is one cell:
//   question id · row · variant (c = classical computer, q = quantum computer) · time frame → value.
// Questions without rows have the single row "-"; questions without time frames the single frame "-".

export const NONE = "none";            // "no opinion"
export const MAX_TEXT = 4000;

export function index(doc) {
  const qs = new Map();
  for (const s of doc.sections) for (const q of s.questions) {
    if (qs.has(q.id)) throw new Error("duplicate question " + q.id);
    qs.set(q.id, { ...q, section: s.id });
  }
  return { doc, qs, riskValues: new Set(doc.risk.map((r) => r.v)) };
}

export const rowsOf = (q) => (q.rows && q.rows.length ? q.rows.map((r) => r.id) : ["-"]);
export const framesOf = (q) => (q.frames && q.frames.length ? q.frames : ["-"]);
export const variantsOf = (q) => (q.quantum ? ["c", "q"] : ["c"]);

// Is this a cell of the questionnaire? Returns the question, or throws.
export function cellQuestion(ix, c) {
  const q = ix.qs.get(c.qid);
  if (!q) throw new Error("unknown question " + c.qid);
  if (!rowsOf(q).includes(c.row)) throw new Error(c.qid + ": unknown row " + c.row);
  if (!variantsOf(q).includes(c.variant)) throw new Error(c.qid + ": unknown variant " + c.variant);
  if (!framesOf(q).includes(c.frame)) throw new Error(c.qid + ": unknown time frame " + c.frame);
  return q;
}

// Is v an allowed value for q? "" means "cleared" (the expert removed an answer).
export function validValue(ix, q, v) {
  if (v === "" || v === NONE) return true;
  if (typeof v !== "string") return false;
  switch (q.kind) {
    case "risk": return ix.riskValues.has(v);
    case "threshold":
    case "choice": return q.options.includes(v);
    case "compare": return /^(10|[0-9])$/.test(v);
    case "text": return v.length <= MAX_TEXT;
    default: return false;
  }
}

export const cellKey = (c) => [c.qid, c.row, c.variant, c.frame].join("|");

// Does this expert see the quantum rows? Any answer to the trigger question at or above the threshold.
export function quantumOn(ix, latest) {
  const t = ix.doc.quantumTrigger;
  if (!t) return true;
  const order = ix.doc.risk.map((r) => r.v);
  const min = order.indexOf(t.atLeast);
  return latest.some((a) => a.qid === t.question && (!t.row || a.row === t.row) && order.indexOf(a.value) >= min && min >= 0);
}

// Warnings (not errors): a cumulative row whose answers go down from one time frame to the next.
export function decreasing(ix, latest) {
  const out = [];
  const by = new Map();
  for (const a of latest) {
    const q = ix.qs.get(a.qid);
    if (!q || !["risk", "threshold"].includes(q.kind) || !a.value || a.value === NONE) continue;
    const k = [a.qid, a.row, a.variant].join("|");
    if (!by.has(k)) by.set(k, new Map());
    by.get(k).set(a.frame, a.value);
  }
  for (const [k, m] of by) {
    const [qid] = k.split("|");
    const q = ix.qs.get(qid);
    const order = q.kind === "risk" ? ix.doc.risk.map((r) => r.v) : q.options;
    const vals = framesOf(q).filter((f) => m.has(f)).map((f) => order.indexOf(m.get(f)));
    for (let i = 1; i < vals.length; i++) if (vals[i] < vals[i - 1]) { out.push(k); break; }
  }
  return out;
}

// The latest value per cell, from an append-only list of answers (ordered by time).
export function latestOf(rows) {
  const m = new Map();
  for (const r of rows) m.set(cellKey(r), r);
  return [...m.values()].filter((r) => r.value !== "");
}

// Counts per cell and value, over the latest answers of every expert.
export function tally(ix, latestByExpert) {
  const out = {};
  for (const list of latestByExpert) for (const a of list) {
    const q = ix.qs.get(a.qid);
    if (!q || q.kind === "text") continue;
    const k = cellKey(a);
    out[k] ||= {};
    out[k][a.value] = (out[k][a.value] || 0) + 1;
  }
  return out;
}

const csvField = (s) => (/[",\n\r]/.test(String(s)) ? '"' + String(s).replace(/"/g, '""') + '"' : String(s));
export const toCsv = (header, rows) => [header, ...rows].map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n";
