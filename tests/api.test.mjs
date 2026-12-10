import { test } from "node:test";
import assert from "node:assert/strict";
import worker, { Delphi } from "../src/index.js";
import { namespace } from "./do_fake.mjs";
import Q from "../questions/round1.json" with { type: "json" };
import { index, rowsOf, framesOf, decreasing } from "../src/core.mjs";

function setup() {
  const env = { ADMIN_KEY: "k".repeat(32), ASSETS: { fetch: () => new Response("page") } };
  env.DELPHI = namespace(Delphi, env);
  const call = async (method, path, body, token) => {
    const headers = { "content-type": "application/json" };
    if (token) headers.authorization = "Bearer " + token;
    const r = await worker.fetch(new Request("http://x" + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env);
    const ct = r.headers.get("content-type") || "";
    return { status: r.status, body: ct.includes("json") ? await r.json() : await r.text() };
  };
  const admin = (m, p, b) => call(m, "/api/admin/" + p, b, env.ADMIN_KEY);
  return { env, call, admin };
}

test("questionnaire file is consistent", () => {
  const ix = index(Q);
  assert.equal(ix.qs.size, 37);
  for (const q of ix.qs.values()) {
    assert.ok(["risk", "threshold", "choice", "compare", "text"].includes(q.kind), q.id);
    if (["threshold", "choice"].includes(q.kind)) assert.ok(q.options.length >= 2, q.id);
    for (const f of framesOf(q)) assert.ok(f === "-" || Q.frames[f], q.id + " " + f);
    assert.equal(new Set(rowsOf(q)).size, rowsOf(q).length, q.id);
  }
  assert.ok(ix.qs.has(Q.quantumTrigger.question));
});

test("admin key is required", async () => {
  const { call } = setup();
  assert.equal((await call("GET", "/api/admin/state", undefined, "wrong")).status, 401);
  assert.equal((await call("GET", "/api/admin/state")).status, 401);
});

test("invite, consent, answer, revise, clear", async () => {
  const { call, admin } = setup();
  const inv = await admin("POST", "invite", { name: "Ada Lovelace", affiliation: "Analytical Engines", email: "ada@example.org", profile_url: "https://dblp.org/pid/x" });
  assert.equal(inv.status, 200);
  const t = inv.body.token;
  assert.match(t, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await call("GET", "/api/me", undefined, "A".repeat(43))).status, 401);

  // round still in draft: reading works, answering not
  let me = await call("GET", "/api/me", undefined, t);
  assert.equal(me.body.consent, false);
  assert.equal((await call("POST", "/api/answers", { cells: [{ qid: "A1", row: "-", variant: "c", frame: "now", value: "128" }] }, t)).status, 409);
  await admin("POST", "round", { action: "open" });
  assert.equal((await call("POST", "/api/answers", { cells: [{ qid: "A1", row: "-", variant: "c", frame: "now", value: "128" }] }, t)).status, 403);
  await call("POST", "/api/consent", { agree: true }, t);

  const cell = (qid, frame, value, row = "-", variant = "c") => ({ qid, row, variant, frame, value });
  let r = await call("POST", "/api/answers", { cells: [cell("A1", "now", "128"), cell("A1", "y30", "112"), cell("A2", "y10", "0.01", "state")] }, t);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.answers.length, 3);
  assert.equal(r.body.quantum, false);
  assert.deepEqual(r.body.warnings, ["A1|-|c"]);           // 128 now, 112 in 30 years: decreasing

  r = await call("POST", "/api/answers", { cells: [cell("A2", "y30", "0.5", "public")] }, t);
  assert.equal(r.body.quantum, false);                     // only the state-actor row turns the CRQC rows on
  r = await call("POST", "/api/answers", { cells: [cell("A2", "y30", "0.25", "state"), cell("A2", "y30", "", "public"), cell("A1", "y30", "")] }, t);
  assert.equal(r.body.quantum, true);
  assert.deepEqual(r.body.warnings, []);
  assert.equal(r.body.answers.length, 3);                   // A1 now, A2 y10, A2 y30

  // invalid cells and values are refused
  for (const bad of [cell("A1", "now", "100"), cell("A9", "now", "128"), cell("A2", "now", "0.5", "nope"), cell("B4", "now", "0.5", "nope"), cell("A1", "now", "128", "-", "q"), cell("B1", "now", "2048", "-", "x")])
    assert.equal((await call("POST", "/api/answers", { cells: [bad] }, t)).status, 400, JSON.stringify(bad));
  assert.equal((await call("POST", "/api/answers", { cells: [cell("B1", "now", "inf", "-", "q"), cell("C1", "y3", "none", "768", "q"), cell("E1", "-", "7"), cell("G3", "-", "More on isogenies."), cell("C10", "y10", "hybrid")] }, t)).status, 200);

  r = await call("POST", "/api/section", { section: "A", expertise: "substantial", confidence: "medium", comment: "No conflicts." }, t);
  assert.equal(r.status, 200);
  assert.equal(r.body.sections[0].expertise, "substantial");
  assert.equal((await call("POST", "/api/section", { section: "A", expertise: "guru" }, t)).status, 400);
});

test("live results, exports without emails, closing and reopening", async () => {
  const { call, admin } = setup();
  await admin("POST", "round", { action: "open" });
  const tokens = [];
  for (const [n, v] of [["Alice", "0.1"], ["Bob", "0.1"], ["Carol", "0.9"]]) {
    const { body } = await admin("POST", "invite", { name: n, affiliation: "Uni, Dept", email: n.toLowerCase() + "@example.org" });
    tokens.push(body.token);
    await call("POST", "/api/consent", { agree: true }, body.token);
    await call("POST", "/api/answers", { cells: [{ qid: "A3", row: "-", variant: "c", frame: "y10", value: v }, { qid: "G3", row: "-", variant: "c", frame: "-", value: n + " says: \"hi\", ok" }] }, body.token);
  }
  const res = (await call("GET", "/api/results")).body;
  assert.equal(res.experts, 3);
  assert.deepEqual(res.tally["A3|-|c|y10"], { "0.1": 2, "0.9": 1 });
  assert.equal(res.texts.length, 3);

  const j = (await call("GET", "/api/export.json")).body;
  assert.equal(j.experts.length, 3);
  assert.ok(!JSON.stringify(j).includes("@example.org"));
  const csv = (await call("GET", "/api/export.csv")).body;
  assert.ok(!csv.includes("@example.org"));
  assert.ok(csv.includes('"Uni, Dept"'));
  assert.ok(csv.includes('"Alice says: ""hi"", ok"'));
  assert.equal(csv.trim().split("\r\n").length, 1 + 6);

  await admin("POST", "round", { action: "close" });
  assert.equal((await call("POST", "/api/answers", { cells: [{ qid: "A3", row: "-", variant: "c", frame: "y3", value: "0.1" }] }, tokens[0])).status, 409);
  assert.equal((await call("GET", "/api/results")).body.experts, 3);
  await admin("POST", "round", { action: "open" });
  assert.equal((await call("POST", "/api/answers", { cells: [{ qid: "A3", row: "-", variant: "c", frame: "y3", value: "0.1" }] }, tokens[0])).status, 200);
});

test("nominations: validation, approval, rejection, relink, revoke", async () => {
  const { call, admin } = setup();
  assert.equal((await call("POST", "/api/nominate", { name: "X", affiliation: "Y", email: "bad" })).status, 400);
  assert.equal((await call("POST", "/api/nominate", { name: "X", affiliation: "Y", email: "x@y.org" })).status, 400); // no profile link
  assert.equal((await call("POST", "/api/nominate", { name: "Xu", affiliation: "Y", email: "xu@y.org", profile_url: "https://dblp.org/pid/1", note: "lattices" })).status, 200);
  assert.equal((await call("POST", "/api/nominate", { name: "Yi", affiliation: "Z", email: "yi@z.org", profile_url: "https://orcid.org/0000" })).status, 200);
  const st = (await admin("GET", "state")).body;
  assert.equal(st.nominations.length, 2);
  const [yi, xu] = st.nominations;
  const ok = await admin("POST", "nomination", { id: xu.id, action: "approve" });
  assert.match(ok.body.token, /^[A-Za-z0-9_-]{43}$/);
  await admin("POST", "nomination", { id: yi.id, action: "reject" });
  assert.equal((await admin("POST", "nomination", { id: yi.id, action: "approve" })).status, 400);

  const e = (await admin("GET", "state")).body.experts[0];
  assert.equal(e.verified_by, "nomination");
  const old = ok.body.token;
  const fresh = (await admin("POST", "relink", { id: e.id })).body.token;
  assert.equal((await call("GET", "/api/me", undefined, old)).status, 401);
  assert.equal((await call("GET", "/api/me", undefined, fresh)).status, 200);
  await admin("POST", "revoke", { id: e.id });
  assert.equal((await call("GET", "/api/me", undefined, fresh)).status, 401);
});

test("decreasing() checks threshold order too", () => {
  const ix = index(Q);
  const a = (frame, value) => ({ qid: "B1", row: "-", variant: "c", frame, value });
  assert.deepEqual(decreasing(ix, [a("now", "3072"), a("y10", "2048")]), ["B1|-|c"]);
  assert.deepEqual(decreasing(ix, [a("now", "2048"), a("y10", "none"), a("y30", "inf")]), []);
});
