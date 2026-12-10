// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Jeroen van de Graaf
// A minimal stand-in for the Cloudflare Durable Objects runtime, for tests and the local test server:
// SQLite storage (node:sqlite), alarms (recorded, fired by hand), no WebSockets.
import { DatabaseSync } from "node:sqlite";

export function makeCtx(db = new DatabaseSync(":memory:")) {
  const kv = new Map();
  const ctx = {
    db, alarm: null,
    storage: {
      sql: {
        exec(q, ...args) {
          const st = db.prepare(q);
          const rows = /^\s*select/i.test(q) ? st.all(...args) : (st.run(...args), []);
          return { toArray: () => rows };
        },
      },
      async put(k, v) { kv.set(k, v); },
      async get(k) { return kv.get(k); },
      async setAlarm(t) { ctx.alarm = t; },
      async getAlarm() { return ctx.alarm; },
      async deleteAll() {
        kv.clear(); ctx.alarm = null;
        for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) db.exec("DROP TABLE " + name);
      },
    },
    blockConcurrencyWhile(fn) { return fn(); },
    acceptWebSocket() {}, getWebSockets() { return []; },
  };
  return ctx;
}

// A namespace binding: idFromName(name) and get(id).fetch(request), one instance (and database) per name.
export function namespace(Cls, env = {}) {
  const objs = new Map();
  const ns = {
    objs,
    idFromName: (name) => name,
    get(id) {
      if (!objs.has(id)) { const ctx = makeCtx(); objs.set(id, { ctx, obj: new Cls(ctx, env) }); }
      const o = objs.get(id);
      return { fetch: (req) => o.obj.fetch(req) };
    },
    // a new instance on the same storage (as after an eviction)
    reload(id) { const o = objs.get(id); o.obj = new Cls(o.ctx, env); return o.obj; },
  };
  return ns;
}
