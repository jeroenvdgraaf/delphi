// Shared helpers for the pages.
export const $ = (s, el = document) => el.querySelector(s);
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export async function api(method, path, body, token) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (token) headers.authorization = "Bearer " + token;
  const r = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const ct = r.headers.get("content-type") || "";
  const data = ct.includes("json") ? await r.json() : await r.text();
  if (!r.ok) throw Object.assign(new Error((data && data.error) || "error " + r.status), { status: r.status });
  return data;
}

// Labels of a value, for every kind of question.
export function valueLabel(doc, q, v) {
  if (v === "none") return "no opinion";
  if (q.kind === "risk") { const r = doc.risk.find((x) => x.v === v); return r ? r.p + " — " + r.words : v; }
  if (q.kind === "threshold") return v === "inf" ? "∞" : v;
  if (q.kind === "choice") return doc.choiceLabels[v] || v;
  return v;
}
export function valuesOf(doc, q) {
  if (q.kind === "risk") return doc.risk.map((r) => r.v);
  if (q.kind === "threshold" || q.kind === "choice") return q.options;
  if (q.kind === "compare") return Array.from({ length: 11 }, (_, i) => String(i));
  return [];
}
export const rowsOf = (q) => (q.rows && q.rows.length ? q.rows : [{ id: "-", label: "" }]);
export const framesOf = (q) => (q.frames && q.frames.length ? q.frames : ["-"]);

export const header = (active) => `
<header class="top"><div class="wrap">
  <a class="brand" href="/">Delphi<small>assessments of cryptographic assumptions</small></a>
  <nav>${[["/", "About"], ["/questions", "Questions"], ["/results", "Results"], ["/nominate", "Take part"]]
    .map(([h, t]) => `<a href="${h}"${h === active ? ' aria-current="page"' : ""}>${t}</a>`).join("")}</nav>
</div></header>`;
export const CONTACT = "info@delphicrypto.org";
// Shown on the home and questions pages until the questionnaire opens; set to "" afterwards.
export const OPENS = "Monday 14 December 2026";
export const footer = `<footer><div class="wrap">Delphi is run by Jeroen van de Graaf and the <a href="https://zkbr.github.io">ZKBR research group</a>, Department of Computer Science, UFMG (Brazil),
based on an initial idea jointly with Arjen K. Lenstra. Contact: <a href="mailto:${CONTACT}">${CONTACT}</a>.<br>
Answers are published with the expert's name; email addresses never are. <a href="https://github.com/jeroenvdgraaf/delphi">Source code</a> (MIT license).</div></footer>`;
