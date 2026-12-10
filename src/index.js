// Live results: answers are public as soon as they are given. Internally a "round" table remains,
// with one round, so that a later edition can be added; the pages never mention rounds.
// Delphi on Cloudflare: static pages (public/) and /api/*, served by one Durable Object (SQLite) named "main".
// Secrets: ADMIN_KEY (wrangler secret put ADMIN_KEY). Experts sign in with a personal link (#t=<token>);
// only the SHA-256 of each token is stored.
import { index, cellQuestion, validValue, latestOf, quantumOn, decreasing, tally, toCsv, MAX_TEXT } from "./core.mjs";
import ROUND1 from "../questions/round1.json" with { type: "json" };

const ROUNDS = { 1: ROUND1 };
const IX = Object.fromEntries(Object.entries(ROUNDS).map(([k, v]) => [k, index(v)]));
const MAX_BODY = 256 * 1024;
const MAX_PENDING = 500;

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname.startsWith("/api/")) {
      const stub = env.DELPHI.get(env.DELPHI.idFromName("main"));
      return stub.fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};

const json = (x, status = 200) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
const err = (msg, status = 400) => json({ error: msg }, status);
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
const sha256 = async (s) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
const b64url = (b) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const newToken = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const now = () => new Date().toISOString();
const str = (v, max = 300) => (typeof v === "string" ? v.trim().slice(0, max) : "");
const emailOk = (e) => /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(e);
const urlOk = (u) => u === "" || /^https:\/\/[^\s]{3,300}$/.test(u);

export class Delphi {
  constructor(ctx, env) {
    this.ctx = ctx; this.env = env;
    this.sql = (q, ...a) => ctx.storage.sql.exec(q, ...a).toArray();
    ctx.blockConcurrencyWhile(async () => this.migrate());
  }

  migrate() {
    this.sql(`CREATE TABLE IF NOT EXISTS experts (id INTEGER PRIMARY KEY, name TEXT NOT NULL, affiliation TEXT NOT NULL,
      email TEXT NOT NULL, profile_url TEXT NOT NULL, verified_by TEXT NOT NULL, token_hash TEXT UNIQUE,
      status TEXT NOT NULL, consent_at TEXT, created_at TEXT NOT NULL)`);
    this.sql(`CREATE TABLE IF NOT EXISTS nominations (id INTEGER PRIMARY KEY, name TEXT NOT NULL, affiliation TEXT NOT NULL,
      email TEXT NOT NULL, profile_url TEXT NOT NULL, note TEXT NOT NULL, status TEXT NOT NULL, expert_id INTEGER, created_at TEXT NOT NULL)`);
    // Append-only: a revision is a new row; value "" means the expert cleared the cell.
    this.sql(`CREATE TABLE IF NOT EXISTS answers (id INTEGER PRIMARY KEY, expert_id INTEGER NOT NULL, round INTEGER NOT NULL,
      qid TEXT NOT NULL, qv INTEGER NOT NULL, row TEXT NOT NULL, variant TEXT NOT NULL, frame TEXT NOT NULL, value TEXT NOT NULL, at TEXT NOT NULL)`);
    this.sql(`CREATE TABLE IF NOT EXISTS sections (id INTEGER PRIMARY KEY, expert_id INTEGER NOT NULL, round INTEGER NOT NULL,
      section TEXT NOT NULL, expertise TEXT NOT NULL, confidence TEXT NOT NULL, comment TEXT NOT NULL, at TEXT NOT NULL)`);
    this.sql(`CREATE TABLE IF NOT EXISTS rounds (round INTEGER PRIMARY KEY, status TEXT NOT NULL, opened_at TEXT, closed_at TEXT)`);
    if (!this.sql("SELECT round FROM rounds").length) this.sql("INSERT INTO rounds (round, status) VALUES (1, 'draft')");
  }

  round() { return this.sql("SELECT round, status, opened_at, closed_at FROM rounds ORDER BY round DESC LIMIT 1")[0]; }

  async fetch(req) {
    const url = new URL(req.url);
    const p = url.pathname;
    let body = null;
    if (req.method === "POST") {
      const raw = await req.text();
      if (raw.length > MAX_BODY) return err("request too large", 413);
      try { body = JSON.parse(raw || "{}"); } catch { return err("invalid JSON"); }
      if (!body || typeof body !== "object" || Array.isArray(body)) return err("invalid JSON");
    }
    try {
      if (p.startsWith("/api/admin/")) {
        if (!(await this.isAdmin(req))) return err("not authorized", 401);
        return await this.admin(p.slice(11), req.method, body, url);
      }
      const route = req.method + " " + p;
      switch (route) {
        case "GET /api/questions": {
          const r = this.round();
          return json(ROUNDS[r.round]);
        }
        case "GET /api/round": return json(this.round());
        case "POST /api/nominate": return this.nominate(body);
        case "GET /api/results": return this.results(+url.searchParams.get("round") || this.round().round, false);
        case "GET /api/export.json": return this.exportJson(+url.searchParams.get("round") || this.round().round, false);
        case "GET /api/export.csv": return this.exportCsv(+url.searchParams.get("round") || this.round().round, false);
      }
      const me = await this.expert(req);
      if (!me) return err("not signed in", 401);
      switch (route) {
        case "GET /api/me": return this.me(me);
        case "POST /api/consent": {
          if (body.agree !== true) return err("consent required");
          if (!me.consent_at) this.sql("UPDATE experts SET consent_at = ?, status = 'active' WHERE id = ?", now(), me.id);
          return this.me({ ...me, consent_at: me.consent_at || now() });
        }
        case "POST /api/answers": return this.answer(me, body);
        case "POST /api/section": return this.section(me, body);
      }
      return err("not found", 404);
    } catch (e) {
      return err(String(e.message || e));
    }
  }

  async isAdmin(req) {
    const key = this.env.ADMIN_KEY;
    const got = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
    if (!key || !got) return false;
    return (await sha256("admin|" + got)) === (await sha256("admin|" + key));
  }

  async expert(req) {
    const t = (req.headers.get("authorization") || "").replace(/^Bearer /, "");
    if (!/^[A-Za-z0-9_-]{43}$/.test(t)) return null;
    const e = this.sql("SELECT * FROM experts WHERE token_hash = ?", await sha256(t))[0];
    return e && e.status !== "revoked" ? e : null;
  }

  answersOf(expertId, round) {
    return this.sql("SELECT qid, qv, row, variant, frame, value, at FROM answers WHERE expert_id = ? AND round = ? ORDER BY id", expertId, round);
  }
  sectionsOf(expertId, round) {
    const m = new Map();
    for (const s of this.sql("SELECT section, expertise, confidence, comment, at FROM sections WHERE expert_id = ? AND round = ? ORDER BY id", expertId, round)) m.set(s.section, s);
    return [...m.values()];
  }

  me(me) {
    const r = this.round();
    const latest = latestOf(this.answersOf(me.id, r.round));
    const ix = IX[r.round];
    return json({
      name: me.name, affiliation: me.affiliation, profile_url: me.profile_url, consent: !!me.consent_at,
      round: r, answers: latest, sections: this.sectionsOf(me.id, r.round),
      quantum: quantumOn(ix, latest), warnings: decreasing(ix, latest),
    });
  }

  answer(me, body) {
    const r = this.round();
    if (r.status !== "open") return err("the questionnaire is not open", 409);
    if (!me.consent_at) return err("consent required", 403);
    const ix = IX[r.round];
    const cells = Array.isArray(body.cells) ? body.cells : null;
    if (!cells || !cells.length || cells.length > 400) return err("cells: 1 to 400");
    const rows = [];
    for (const c of cells) {
      const cell = { qid: str(c.qid, 20), row: str(c.row, 40), variant: str(c.variant, 2), frame: str(c.frame, 8) };
      const q = cellQuestion(ix, cell);
      const v = typeof c.value === "string" ? c.value.slice(0, MAX_TEXT + 1) : c.value === null ? "" : c.value;
      if (!validValue(ix, q, v)) throw new Error(q.id + ": invalid value");
      rows.push([me.id, r.round, cell.qid, q.v, cell.row, cell.variant, cell.frame, v]);
    }
    const at = now();
    this.ctx.storage.transactionSync ? this.ctx.storage.transactionSync(() => this.insertAnswers(rows, at)) : this.insertAnswers(rows, at);
    return this.me(me);
  }
  insertAnswers(rows, at) {
    for (const x of rows) this.sql("INSERT INTO answers (expert_id, round, qid, qv, row, variant, frame, value, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", ...x, at);
  }

  section(me, body) {
    const r = this.round();
    if (r.status !== "open") return err("the questionnaire is not open", 409);
    if (!me.consent_at) return err("consent required", 403);
    const doc = ROUNDS[r.round];
    const s = str(body.section, 4);
    if (!doc.sections.some((x) => x.id === s)) return err("unknown section");
    const expertise = str(body.expertise, 40), confidence = str(body.confidence, 40);
    if (expertise && !doc.expertise.includes(expertise)) return err("invalid expertise");
    if (confidence && !doc.confidence.includes(confidence)) return err("invalid confidence");
    const comment = typeof body.comment === "string" ? body.comment.slice(0, MAX_TEXT) : "";
    this.sql("INSERT INTO sections (expert_id, round, section, expertise, confidence, comment, at) VALUES (?, ?, ?, ?, ?, ?, ?)", me.id, r.round, s, expertise, confidence, comment, now());
    return this.me(me);
  }

  nominate(b) {
    const n = { name: str(b.name, 120), affiliation: str(b.affiliation, 200), email: str(b.email, 254).toLowerCase(), profile_url: str(b.profile_url, 300), note: str(b.note, 2000) };
    if (!n.name || !n.affiliation) return err("name and affiliation are required");
    if (!emailOk(n.email)) return err("invalid email address");
    if (!urlOk(n.profile_url) || !n.profile_url) return err("a profile link (DBLP, Google Scholar, ORCID or homepage, https) is required");
    if (this.sql("SELECT COUNT(*) AS c FROM nominations WHERE status = 'pending'")[0].c >= MAX_PENDING) return err("too many pending nominations; please try later", 503);
    if (this.sql("SELECT id FROM nominations WHERE email = ? AND status = 'pending'", n.email).length) return json({ ok: true });
    this.sql("INSERT INTO nominations (name, affiliation, email, profile_url, note, status, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)", n.name, n.affiliation, n.email, n.profile_url, n.note, now());
    return json({ ok: true });
  }

  // ---- results and exports: closed rounds for everyone, any round for the administrator
  visible(round, admin) {
    const r = this.sql("SELECT * FROM rounds WHERE round = ?", round)[0];
    if (!r || !ROUNDS[round]) throw new Error("unknown round");
    return r;   // live results: public at any time
  }
  panel(round) {
    return this.sql("SELECT DISTINCT e.id, e.name, e.affiliation, e.profile_url, e.verified_by FROM experts e JOIN answers a ON a.expert_id = e.id WHERE a.round = ? ORDER BY e.name", round);
  }
  results(round, admin) {
    const r = this.visible(round, admin);
    if (!r) return json({ round, status: this.sql("SELECT status FROM rounds WHERE round = ?", round)[0]?.status, hidden: true });
    const ix = IX[round];
    const experts = this.panel(round).map((e) => ({ ...e, answers: latestOf(this.answersOf(e.id, round)), sections: this.sectionsOf(e.id, round) }));
    return json({
      round, status: r.status, experts: experts.length,
      tally: tally(ix, experts.map((e) => e.answers)),
      texts: experts.flatMap((e) => e.answers.filter((a) => ix.qs.get(a.qid)?.kind === "text").map((a) => ({ qid: a.qid, name: e.name, text: a.value }))),
      comments: experts.flatMap((e) => e.sections.filter((s) => s.comment).map((s) => ({ section: s.section, name: e.name, text: s.comment }))),
    });
  }
  exportJson(round, admin) {
    const r = this.visible(round, admin);
    if (!r) return err("results are published when the round closes", 403);
    const experts = this.panel(round).map((e) => {
      const history = this.answersOf(e.id, round);
      return { name: e.name, affiliation: e.affiliation, profile_url: e.profile_url, verified_by: e.verified_by,
        sections: this.sectionsOf(e.id, round), answers: latestOf(history), history };
    });
    return json({ delphi: "https://delphicrypto.org", round, status: r.status, questionnaire: ROUNDS[round].version, exported_at: now(), experts });
  }
  exportCsv(round, admin) {
    const r = this.visible(round, admin);
    if (!r) return err("results are published when the round closes", 403);
    const rows = [];
    for (const e of this.panel(round)) for (const a of latestOf(this.answersOf(e.id, round)))
      rows.push([round, e.name, e.affiliation, e.verified_by, a.qid, a.qv, a.row, a.variant === "q" ? "quantum" : "classical", a.frame, a.value, a.at]);
    const csv = toCsv(["round", "name", "affiliation", "verified_by", "question", "question_version", "row", "computer", "time_frame", "value", "answered_at"], rows);
    return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="delphi.csv"`, "cache-control": "no-store" } });
  }

  // ---- administration
  async admin(path, method, b, url) {
    const route = method + " " + path;
    switch (route) {
      case "GET state": {
        const counts = this.sql("SELECT expert_id, COUNT(DISTINCT qid) AS q, MAX(at) AS last FROM answers WHERE round = ? GROUP BY expert_id", this.round().round);
        const by = Object.fromEntries(counts.map((c) => [c.expert_id, c]));
        return json({
          round: this.round(),
          experts: this.sql("SELECT id, name, affiliation, email, profile_url, verified_by, status, consent_at, created_at FROM experts ORDER BY id").map((e) => ({ ...e, questions: by[e.id]?.q || 0, last: by[e.id]?.last || null })),
          nominations: this.sql("SELECT * FROM nominations ORDER BY id DESC"),
        });
      }
      case "POST invite": {
        const e = { name: str(b.name, 120), affiliation: str(b.affiliation, 200), email: str(b.email, 254).toLowerCase(), profile_url: str(b.profile_url, 300) };
        if (!e.name || !e.affiliation || !emailOk(e.email) || !urlOk(e.profile_url)) return err("name, affiliation and a valid email are required");
        if (this.sql("SELECT id FROM experts WHERE email = ?", e.email).length) return err("an expert with this email already exists");
        return json(await this.createExpert(e, "invitation"));
      }
      case "POST nomination": {
        const n = this.sql("SELECT * FROM nominations WHERE id = ?", +b.id)[0];
        if (!n || n.status !== "pending") return err("no such pending nomination");
        if (b.action === "reject") { this.sql("UPDATE nominations SET status = 'rejected' WHERE id = ?", n.id); return json({ ok: true }); }
        if (b.action !== "approve") return err("action: approve or reject");
        if (this.sql("SELECT id FROM experts WHERE email = ?", n.email).length) return err("an expert with this email already exists");
        const out = await this.createExpert(n, "nomination");
        this.sql("UPDATE nominations SET status = 'approved', expert_id = ? WHERE id = ?", out.id, n.id);
        return json(out);
      }
      case "POST relink": {
        const e = this.sql("SELECT id FROM experts WHERE id = ?", +b.id)[0];
        if (!e) return err("no such expert");
        const token = newToken();
        this.sql("UPDATE experts SET token_hash = ?, status = CASE status WHEN 'revoked' THEN 'invited' ELSE status END WHERE id = ?", await sha256(token), e.id);
        return json({ id: e.id, token });
      }
      case "POST revoke": {
        this.sql("UPDATE experts SET status = 'revoked' WHERE id = ?", +b.id);
        return json({ ok: true });
      }
      case "POST round": {
        const r = this.round();
        if (b.action === "open" && r.status === "draft") this.sql("UPDATE rounds SET status = 'open', opened_at = ? WHERE round = ?", now(), r.round);
        else if (b.action === "close" && r.status === "open") this.sql("UPDATE rounds SET status = 'closed', closed_at = ? WHERE round = ?", now(), r.round);
        else if (b.action === "open" && r.status === "closed") this.sql("UPDATE rounds SET status = 'open', closed_at = NULL WHERE round = ?", r.round);
        else return err("cannot " + b.action + " a questionnaire that is " + r.status);
        return json(this.round());
      }
      case "GET results": return this.results(+url.searchParams.get("round") || this.round().round, true);
      case "GET export.json": return this.exportJson(+url.searchParams.get("round") || this.round().round, true);
      case "GET export.csv": return this.exportCsv(+url.searchParams.get("round") || this.round().round, true);
    }
    return err("not found", 404);
  }

  async createExpert(e, how) {
    const token = newToken();
    this.sql("INSERT INTO experts (name, affiliation, email, profile_url, verified_by, token_hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'invited', ?)",
      e.name, e.affiliation, e.email, e.profile_url || "", how, await sha256(token), now());
    const id = this.sql("SELECT id FROM experts WHERE email = ?", e.email)[0].id;
    return { id, token };
  }
}
