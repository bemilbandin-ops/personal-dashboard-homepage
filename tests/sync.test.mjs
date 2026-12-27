import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = name => readFileSync(new URL(`../src/${name}.js`, import.meta.url), "utf8");

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: key => map.delete(key),
    _dump: () => Object.fromEntries(map)
  };
}

function makeFakeSupabase({ session = null, rows = [], signInResult = null, signInError = null, selectError = null } = {}) {
  const upserts = [];
  const deletes = [];
  const authListeners = [];
  let currentRows = [...rows];
  let currentSession = session;

  const client = {
    auth: {
      async getSession() {
        return { data: { session: currentSession }, error: null };
      },
      onAuthStateChange(fn) {
        authListeners.push(fn);
        return { data: { subscription: { unsubscribe() {} } } };
      },
      async signInWithPassword({ email }) {
        if (signInError) return { data: { session: null, user: null }, error: signInError };
        const res = signInResult || {
          session: { access_token: "tok-123", user: { id: "user-1", email } },
          user: { id: "user-1", email }
        };
        currentSession = res.session;
        authListeners.forEach(fn => fn("SIGNED_IN", res.session));
        return { data: res, error: null };
      },
      async signOut() {
        currentSession = null;
        authListeners.forEach(fn => fn("SIGNED_OUT", null));
        return { error: null };
      }
    },
    from(table) {
      return {
        select() {
          const filters = {};
          const builder = {
            eq(col, val) { filters[col] = val; return builder; },
            in(col, vals) {
              filters[col] = vals;
              const matched = currentRows.filter(r =>
                (!filters.user_id || r.user_id === filters.user_id) &&
                vals.includes(r.key)
              );
              if (selectError) return Promise.resolve({ data: null, error: selectError });
              return Promise.resolve({ data: matched, error: null });
            }
          };
          return builder;
        },
        upsert(payload, opts) {
          const list = Array.isArray(payload) ? payload : [payload];
          upserts.push({ table, rows: list, opts });
          list.forEach(row => {
            const idx = currentRows.findIndex(r => r.user_id === row.user_id && r.key === row.key);
            if (idx >= 0) currentRows[idx] = row;
            else currentRows.push(row);
          });
          return Promise.resolve({ error: null });
        },
        delete() {
          const filters = {};
          const builder = {
            eq(col, val) { filters[col] = val; return builder; },
            in(col, vals) {
              deletes.push({ table, filters, vals });
              currentRows = currentRows.filter(r => !(r.user_id === filters.user_id && vals.includes(r.key)));
              return Promise.resolve({ error: null });
            }
          };
          return builder;
        }
      };
    }
  };

  return {
    supabase: { createClient: () => client },
    upserts,
    deletes,
    getRows: () => currentRows
  };
}

function loadSyncEnv({ initialStorage = {}, cloudRows = [], session = null, fetchImpl = null, signInError = null, selectError = null } = {}) {
  const localStorage = makeMemoryStorage(initialStorage);
  const fake = makeFakeSupabase({ session, rows: cloudRows, signInError, selectError });
  const timers = new Map();
  let nextTimerId = 1;
  const fetchCalls = [];

  const context = {
    localStorage,
    supabase: fake.supabase,
    Intl,
    Date,
    setTimeout: (fn) => {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: id => timers.delete(id),
    fetch: fetchImpl || (async (url, init) => {
      fetchCalls.push({ url, init });
      return { ok: true, status: 200 };
    })
  };
  context.window = context;

  vm.runInNewContext(source("storage"), context);
  vm.runInNewContext(source("sync"), context);

  return {
    Aura: context.Aura,
    localStorage,
    fake,
    fetchCalls,
    runTimers: async () => {
      const fns = [...timers.values()];
      timers.clear();
      for (const fn of fns) fn();
      await new Promise(resolve => setTimeout(resolve, 10));
    }
  };
}

test("signIn pulls cloud data without overwriting it with local defaults and notifies pull listeners", async () => {
  const cloudShortcuts = [{ id: "1", title: "Cloud Link", type: "web", target: "https://cloud.example", showOnHome: true, icon: "code", color: "blue" }];
  const cloudPrefs = { is24Hour: false, isCelsius: false, iconset: "radix" };

  const env = loadSyncEnv({
    initialStorage: {
      "aura:preferences": JSON.stringify({ is24Hour: true, isCelsius: true, iconset: "default" }),
      "aura:scratchpad": JSON.stringify("Buy groceries"),
      "aura:tasks": JSON.stringify([])
    },
    cloudRows: [
      { user_id: "user-1", key: "preferences", value: cloudPrefs, updated_at: "2026-12-13T08:00:00Z" },
      { user_id: "user-1", key: "shortcuts", value: cloudShortcuts, updated_at: "2026-12-13T08:00:00Z" },
      { user_id: "user-1", key: "scratchpad", value: "My real cloud notes", updated_at: "2026-12-13T08:00:00Z" },
      { user_id: "user-1", key: "tasks", value: [{ id: "t1", title: "Ship sync fix", completed: false }], updated_at: "2026-12-13T08:00:00Z" }
    ]
  });

  const pulledEvents = [];
  env.Aura.sync.onPull(detail => pulledEvents.push(detail));

  await env.Aura.sync.signIn("test@example.com", "secret123");

  // Cloud values must win in localStorage
  assert.equal(JSON.stringify(env.Aura.storage.get("preferences", null)), JSON.stringify(cloudPrefs));
  assert.equal(JSON.stringify(env.Aura.storage.get("shortcuts", null)), JSON.stringify(cloudShortcuts));
  assert.equal(env.Aura.storage.get("scratchpad", null), "My real cloud notes");
  assert.equal(JSON.stringify(env.Aura.storage.get("tasks", null)), JSON.stringify([{ id: "t1", title: "Ship sync fix", completed: false }]));

  // Cloud rows must NOT have been overwritten by local defaults
  assert.equal(env.fake.upserts.length, 0);

  // Pull listener must have fired so the live UI refreshes
  assert.equal(pulledEvents.length, 1);
  assert.equal(pulledEvents[0].force, true);
  assert.equal(JSON.stringify([...pulledEvents[0].keys].sort()), JSON.stringify(["preferences", "scratchpad", "shortcuts", "tasks"]));
});

test("storage.set queues and upserts all user keys including shortcuts and notes-library", async () => {
  const session = { access_token: "tok-123", user: { id: "user-1", email: "test@example.com" } };
  const env = loadSyncEnv({ session });
  await env.Aura.sync.init();

  env.Aura.storage.set("shortcuts", [{ id: "s1", title: "Docs", type: "web", target: "https://docs.example", showOnHome: true }]);
  env.Aura.storage.set("notes-library", [{ id: "n1", title: "Note", content: "Hello" }]);
  env.Aura.storage.set("weather:location", { location: "Stockholm", latitude: 59.33, longitude: 18.06 });

  await env.runTimers();

  const keysInCloud = env.fake.getRows().map(r => r.key).sort();
  assert.deepEqual(keysInCloud, ["notes-library", "shortcuts", "weather:location"]);
});

test("flushPending with keepalive sends pending edits immediately via fetch keepalive", async () => {
  const session = { access_token: "tok-keepalive", user: { id: "user-1", email: "test@example.com" } };
  const env = loadSyncEnv({ session });
  await env.Aura.sync.init();

  env.Aura.storage.set("scratchpad", "Quick note before closing tab");
  await env.Aura.sync.flushPending({ keepalive: true });

  assert.equal(env.fetchCalls.length, 1);
  assert.equal(env.fetchCalls[0].init.keepalive, true);
  assert.equal(env.fetchCalls[0].init.method, "POST");
  assert.match(env.fetchCalls[0].url, /\/rest\/v1\/user_settings\?on_conflict=user_id,key$/);
  const body = JSON.parse(env.fetchCalls[0].init.body);
  assert.equal(body[0].key, "scratchpad");
  assert.equal(body[0].value, "Quick note before closing tab");
});

test("dirty keys saved while offline are flushed on next init instead of overwritten by stale cloud data", async () => {
  const session = { access_token: "tok-123", user: { id: "user-1", email: "test@example.com" } };
  const env = loadSyncEnv({
    session,
    initialStorage: {
      "aura:scratchpad": JSON.stringify("Edited offline"),
      "aura:_dirty_sync_keys": JSON.stringify(["scratchpad"])
    },
    cloudRows: [
      { user_id: "user-1", key: "scratchpad", value: "Older cloud text", updated_at: "2026-12-13T07:00:00Z" }
    ]
  });

  await env.Aura.sync.init();

  assert.equal(env.Aura.storage.get("scratchpad", ""), "Edited offline");
  const cloudRow = env.fake.getRows().find(r => r.key === "scratchpad");
  assert.equal(cloudRow.value, "Edited offline");
  assert.equal(env.localStorage.getItem("aura:_dirty_sync_keys"), null);
});

test("index.html loads supabase.js and sync.js directly and app.js initializes sync on startup", () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = source("app");

  assert.match(html, /<script\s+defer\s+src="src\/supabase\.js"/);
  assert.match(html, /<script\s+defer\s+src="src\/sync\.js"/);
  assert.match(app, /ensureSyncReady\(\)/);
  assert.doesNotMatch(app, /persistCurrentSyncValues/);
});

test("failed signIn records lastError and Sign in failed status", async () => {
  const authError = { message: "Invalid login credentials", code: "invalid_credentials" };
  const env = loadSyncEnv({ signInError: authError });

  await assert.rejects(() => env.Aura.sync.signIn("bad@example.com", "wrong"));

  const state = env.Aura.sync.getState();
  assert.equal(state.status, "Sign in failed");
  assert.equal(state.lastError.message, "Invalid login credentials");
  assert.equal(state.user, null);
});

test("failed init resets readyPromise so a later retry can succeed", async () => {
  const localStorage = makeMemoryStorage();
  let shouldFail = true;
  const fake = makeFakeSupabase();
  const context = {
    localStorage,
    supabase: {
      createClient: () => {
        if (shouldFail) throw new Error("Temporary failure");
        return fake.supabase.createClient();
      }
    },
    Intl,
    Date,
    setTimeout,
    clearTimeout,
    fetch: async () => ({ ok: true, status: 200 })
  };
  context.window = context;

  vm.runInNewContext(source("storage"), context);
  vm.runInNewContext(source("sync"), context);

  await context.Aura.sync.init();
  assert.equal(context.Aura.sync.client, null);
  assert.equal(context.Aura.sync.readyPromise, null);
  assert.equal(context.Aura.sync.status, "Cloud sync unavailable");

  shouldFail = false;
  await context.Aura.sync.init();
  assert.ok(context.Aura.sync.client);
  assert.equal(context.Aura.sync.status, "Not signed in");
  assert.equal(context.Aura.sync.lastError, null);
});

test("pull failure after signIn preserves user and records sync error", async () => {
  const rlsError = { message: "permission denied for table user_settings", code: "42501" };
  const env = loadSyncEnv({ selectError: rlsError });

  await assert.rejects(() => env.Aura.sync.signIn("test@example.com", "secret123"));

  const state = env.Aura.sync.getState();
  assert.equal(state.user?.email, "test@example.com");
  assert.equal(state.status, "Signed in, but cloud sync failed");
  assert.equal(state.lastError?.code, "42501");
});
