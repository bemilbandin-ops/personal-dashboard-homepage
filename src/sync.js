window.Aura = window.Aura || {};

Aura.syncConfig = Aura.syncConfig || {
  url: "https://bwcuqgchaskkrblpmkmd.supabase.co",
  anonKey: "sb_publishable_e1FKf4_ZZmIViuEQrqQXCw_lMc54T-P"
};

Aura.sync = {
  table: "user_settings",
  defaultKeys: [
    "preferences",
    "shortcuts",
    "scratchpad",
    "notes-library",
    "tasks",
    "focus-history",
    "atmosphere",
    "weather:location",
    "time-tools:alarms",
    "widgets-layout"
  ],
  dirtyStorageKey: "aura:_dirty_sync_keys",
  client: null,
  user: null,
  session: null,
  initialized: false,
  initializing: false,
  readyPromise: null,
  sdkPromise: null,
  _pullPromise: null,
  _authenticating: false,
  _lifecycleBound: false,
  saveTimers: new Map(),
  pendingSaves: new Map(),
  listeners: new Set(),
  pullListeners: new Set(),
  cloudKeys: new Set(),
  status: "Sync not configured",
  lastError: null,
  lastSyncedAt: null,
  lastPulledAt: 0,

  get keys() {
    if (Aura.storage?.syncKeys instanceof Set && Aura.storage.syncKeys.size > 0) {
      return [...Aura.storage.syncKeys];
    }
    return this.defaultKeys;
  },

  isConfigured() {
    const { url, anonKey } = Aura.syncConfig || {};
    return Boolean(
      url &&
      anonKey &&
      !url.includes("YOUR_SUPABASE") &&
      !anonKey.includes("YOUR_SUPABASE")
    );
  },

  getUser() {
    return this.user;
  },

  getStatus() {
    return this.status;
  },

  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  },

  onPull(listener) {
    this.pullListeners.add(listener);
    return () => this.pullListeners.delete(listener);
  },

  notify() {
    const state = this.getState();
    this.listeners.forEach(listener => listener(state));
  },

  notifyPull(pulledKeys, options = {}) {
    const detail = { keys: [...pulledKeys], force: Boolean(options.force) };
    this.pullListeners.forEach(listener => listener(detail));
  },

  getState() {
    return {
      configured: this.isConfigured(),
      user: this.user,
      status: this.status,
      lastError: this.lastError,
      lastSyncedAt: this.lastSyncedAt,
      cloudKeys: [...this.cloudKeys]
    };
  },

  setStatus(status, error = null) {
    this.status = status;
    this.lastError = error;
    this.notify();
  },

  formatSyncedStatus(prefix = "Synced") {
    if (!this.user) return "Not signed in";
    if (!this.lastSyncedAt) return `Signed in as ${this.user.email}`;
    const time = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" }).format(new Date(this.lastSyncedAt));
    return `${prefix} as ${this.user.email} (${time})`;
  },

  getDirtyKeys() {
    try {
      const raw = localStorage.getItem(this.dirtyStorageKey);
      const parsed = raw ? JSON.parse(raw) : [];
      return new Set(Array.isArray(parsed) ? parsed.filter(key => this.keys.includes(key)) : []);
    } catch {
      return new Set();
    }
  },

  _writeDirtyKeys(set) {
    try {
      if (!set.size) localStorage.removeItem(this.dirtyStorageKey);
      else localStorage.setItem(this.dirtyStorageKey, JSON.stringify([...set]));
    } catch {
      // Ignore storage quota/availability errors.
    }
  },

  markDirty(key) {
    if (!this.keys.includes(key)) return;
    const dirty = this.getDirtyKeys();
    dirty.add(key);
    this._writeDirtyKeys(dirty);
  },

  clearDirty(key) {
    const dirty = this.getDirtyKeys();
    if (dirty.delete(key)) this._writeDirtyKeys(dirty);
  },

  clearAllDirty() {
    try {
      localStorage.removeItem(this.dirtyStorageKey);
    } catch {
      // Ignore.
    }
  },

  bindLifecycle() {
    if (this._lifecycleBound || typeof document === "undefined" || typeof addEventListener !== "function") return;
    this._lifecycleBound = true;

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.flushPending({ keepalive: true });
      } else if (document.visibilityState === "visible" && this.user && Date.now() - this.lastPulledAt > 15000) {
        this.pull({ skipInit: true }).catch(error => this.setStatus("Cloud sync failed", error));
      }
    });

    addEventListener("focus", () => {
      if (this.user && Date.now() - this.lastPulledAt > 15000) {
        this.pull({ skipInit: true }).catch(error => this.setStatus("Cloud sync failed", error));
      }
    });

    addEventListener("online", () => {
      if (this.user) {
        this.flushDirtyKeys({ skipInit: true })
          .then(() => this.pull({ skipInit: true }))
          .catch(error => this.setStatus("Cloud sync failed", error));
      } else if (!this.client) {
        this.init().catch(error => this.setStatus("Cloud sync unavailable", error));
      }
    });

    addEventListener("pagehide", () => {
      this.flushPending({ keepalive: true });
    });
  },

  async init() {
    if (this.readyPromise) return this.readyPromise;
    this.readyPromise = this._init();
    return this.readyPromise;
  },

  async _init() {
    this.bindLifecycle();

    if (!this.isConfigured()) {
      this.setStatus("Sync not configured");
      this.initialized = true;
      return;
    }

    this.initializing = true;

    try {
      await this.loadSupabaseSdk();
      const { url, anonKey } = Aura.syncConfig;
      this.client = window.supabase.createClient(url, anonKey);

      const { data, error } = await this.client.auth.getSession();
      if (error) throw error;

      this.session = data.session;
      this.user = data.session?.user || null;

      this.client.auth.onAuthStateChange((event, session) => {
        this.session = session;
        this.user = session?.user || null;

        if (event === "INITIAL_SESSION") return;
        if (event === "TOKEN_REFRESHED") {
          this.notify();
          return;
        }
        if (event === "SIGNED_OUT") {
          this.cloudKeys.clear();
          this.pendingSaves.clear();
          this.saveTimers.forEach(timer => clearTimeout(timer));
          this.saveTimers.clear();
          this.clearAllDirty();
          this.lastSyncedAt = null;
          this.setStatus("Not signed in");
          return;
        }
        if (this._authenticating) return;

        this.setStatus(this.user ? `Signed in as ${this.user.email}` : "Not signed in");
        if (this.user && event === "SIGNED_IN") {
          this.pull({ skipInit: true, forceReload: true }).catch(err => this.setStatus("Cloud sync failed", err));
        }
      });

      if (this.user) {
        this.setStatus(`Syncing as ${this.user.email}…`);
        await this.flushDirtyKeys({ skipInit: true });
        await this.pull({ skipInit: true, forceReload: true });
      } else {
        this.setStatus("Not signed in");
      }
    } catch (error) {
      if (!this.client) this.readyPromise = null;
      this.setStatus("Cloud sync unavailable", error);
    } finally {
      this.initializing = false;
      this.initialized = true;
    }
  },

  loadSupabaseSdk() {
    if (window.supabase?.createClient) return Promise.resolve();
    if (this.sdkPromise) return this.sdkPromise;

    this.sdkPromise = new Promise((resolve, reject) => {
      const existing = document.querySelector('script[data-supabase-js="true"]');
      if (existing) {
        if (window.supabase?.createClient) {
          resolve();
          return;
        }
        let settled = false;
        const finish = fn => {
          if (settled) return;
          settled = true;
          clearTimeout(timeoutId);
          fn();
        };
        const timeoutId = setTimeout(() => {
          this.sdkPromise = null;
          finish(() => reject(new Error("Supabase SDK load timed out")));
        }, 10000);
        existing.addEventListener("load", () => finish(() => {
          if (window.supabase?.createClient) resolve();
          else {
            this.sdkPromise = null;
            reject(new Error("Supabase SDK unavailable"));
          }
        }), { once: true });
        existing.addEventListener("error", () => {
          this.sdkPromise = null;
          finish(() => reject(new Error("Supabase SDK unavailable")));
        }, { once: true });
        return;
      }

      const script = document.createElement("script");
      script.src = "src/supabase.js";
      script.defer = true;
      script.dataset.supabaseJs = "true";
      script.addEventListener("load", () => resolve(), { once: true });
      script.addEventListener("error", () => reject(new Error("Supabase SDK unavailable")), { once: true });
      document.head.append(script);
    });

    return this.sdkPromise;
  },

  async signUp(email, password) {
    await this.init();
    this.requireClient();

    this._authenticating = true;
    try {
      this.setStatus("Creating account…");
      const { data, error } = await this.client.auth.signUp({ email, password });
      if (error) {
        this.setStatus("Account creation failed", error);
        throw error;
      }

      this.session = data.session;
      this.user = data.session?.user || null;

      if (this.user) {
        this.clearAllDirty();
        this.setStatus(`Syncing as ${this.user.email}…`);
        try {
          await this.pull({ skipInit: true, forceReload: true });
        } catch (pullError) {
          this.setStatus("Account created, but cloud sync failed", pullError);
          throw pullError;
        }
      } else {
        this.setStatus("Account created. Check your email to confirm before logging in.");
      }

      return data;
    } finally {
      this._authenticating = false;
    }
  },

  async signIn(email, password) {
    await this.init();
    this.requireClient();

    this._authenticating = true;
    try {
      this.setStatus("Logging in…");
      const { data, error } = await this.client.auth.signInWithPassword({ email, password });
      if (error) {
        this.setStatus("Sign in failed", error);
        throw error;
      }

      this.session = data.session;
      this.user = data.user;
      this.pendingSaves.clear();
      this.saveTimers.forEach(timer => clearTimeout(timer));
      this.saveTimers.clear();
      this.clearAllDirty();

      this.setStatus(`Syncing as ${this.user.email}…`);
      try {
        await this.pull({ skipInit: true, forceReload: true });
      } catch (pullError) {
        this.setStatus("Signed in, but cloud sync failed", pullError);
        throw pullError;
      }
      return data;
    } finally {
      this._authenticating = false;
    }
  },

  async signOut() {
    await this.init();
    if (!this.client) return;

    await this.flushPending();
    const { error } = await this.client.auth.signOut();
    if (error) {
      this.setStatus("Sign out failed", error);
      throw error;
    }

    this.session = null;
    this.user = null;
    this.cloudKeys.clear();
    this.pendingSaves.clear();
    this.clearAllDirty();
    this.lastSyncedAt = null;
    this.setStatus("Not signed in");
  },

  requireClient() {
    if (!this.client) throw new Error("Add your Supabase Project URL and anon public key in src/sync.js first.");
  },

  async syncNow() {
    await this.init();
    this.requireClient();
    if (!this.user) {
      this.setStatus("Not signed in");
      return;
    }
    this.setStatus(`Syncing as ${this.user.email}…`);
    try {
      await this.flushPending();
      await this.flushDirtyKeys({ skipInit: true });
      await this.pull({ skipInit: true, forceReload: true });
    } catch (error) {
      this.setStatus("Cloud sync failed", error);
      throw error;
    }
  },

  async pull({ skipInit = false, forceReload = false } = {}) {
    if (!skipInit) await this.init();
    if (!this.client || !this.user) return;
    if (this._pullPromise) return this._pullPromise;

    this._pullPromise = (async () => {
      const syncKeys = this.keys;
      const dirtyKeys = this.getDirtyKeys();

      const { data, error } = await this.client
        .from(this.table)
        .select("key,value,updated_at")
        .eq("user_id", this.user.id)
        .in("key", syncKeys);

      if (error) throw error;

      const seen = new Set();
      const pulledKeys = [];
      (data || []).forEach(row => {
        if (!syncKeys.includes(row.key)) return;
        seen.add(row.key);
        if (dirtyKeys.has(row.key) || this.pendingSaves.has(row.key)) return;
        Aura.storage.setLocalOnly(row.key, row.value);
        pulledKeys.push(row.key);
      });
      this.cloudKeys = seen;
      this.lastPulledAt = Date.now();

      if (pulledKeys.length > 0 || forceReload) {
        this.notifyPull(pulledKeys, { force: forceReload });
      }

      const missingInCloud = syncKeys
        .filter(key => !seen.has(key) && Aura.storage.has(key))
        .map(key => [key, Aura.storage.get(key, null)]);

      if (missingInCloud.length > 0) {
        await this.saveEntries(missingInCloud, { skipInit: true });
      }

      this.lastSyncedAt = Date.now();
      this.setStatus(this.formatSyncedStatus("Synced"));
    })();

    try {
      return await this._pullPromise;
    } finally {
      this._pullPromise = null;
    }
  },

  async flushDirtyKeys({ skipInit = false } = {}) {
    if (!skipInit) await this.init();
    if (!this.client || !this.user) return;

    const dirty = [...this.getDirtyKeys()];
    if (!dirty.length) return;

    const entries = dirty
      .filter(key => Aura.storage.has(key))
      .map(key => [key, Aura.storage.get(key, null)]);

    if (entries.length > 0) {
      await this.saveEntries(entries, { skipInit: true });
    }
    dirty.forEach(key => this.clearDirty(key));
  },

  async pushLocal({ skipInit = false } = {}) {
    if (!skipInit) await this.init();
    if (!this.client || !this.user) return;

    const entries = this.keys
      .filter(key => Aura.storage.has(key))
      .map(key => [key, Aura.storage.get(key, null)]);

    if (entries.length > 0) {
      await this.saveEntries(entries, { skipInit: true });
    }
  },

  queueSave(key, value) {
    if (!this.keys.includes(key)) return;
    if (this.user) this.markDirty(key);

    this.pendingSaves.set(key, value);
    clearTimeout(this.saveTimers.get(key));
    const timer = setTimeout(() => {
      this.saveTimers.delete(key);
      const latestValue = this.pendingSaves.has(key) ? this.pendingSaves.get(key) : value;
      this.pendingSaves.delete(key);
      this.saveNow(key, latestValue).catch(error => this.setStatus("Cloud save failed", error));
    }, 400);
    this.saveTimers.set(key, timer);
  },

  flushPending({ keepalive = false } = {}) {
    const entries = [];
    this.saveTimers.forEach((timer, key) => {
      clearTimeout(timer);
      if (this.pendingSaves.has(key)) {
        entries.push([key, this.pendingSaves.get(key)]);
        this.pendingSaves.delete(key);
      }
    });
    this.saveTimers.clear();

    if (!entries.length) return Promise.resolve();
    if (!this.user) return Promise.resolve();

    if (keepalive && this.session?.access_token && typeof fetch === "function") {
      const { url, anonKey } = Aura.syncConfig || {};
      if (url && anonKey) {
        const now = new Date().toISOString();
        const rows = entries.map(([key, value]) => ({
          user_id: this.user.id,
          key,
          value: value === undefined ? null : value,
          updated_at: now
        }));
        return fetch(`${url}/rest/v1/${this.table}?on_conflict=user_id,key`, {
          method: "POST",
          keepalive: true,
          headers: {
            apikey: anonKey,
            Authorization: `Bearer ${this.session.access_token}`,
            "Content-Type": "application/json",
            Prefer: "resolution=merge-duplicates"
          },
          body: JSON.stringify(rows)
        }).then(response => {
          if (response.ok) entries.forEach(([key]) => this.clearDirty(key));
        }).catch(() => {
          // Dirty keys remain in localStorage and will flush on next tab open.
        });
      }
    }

    return this.saveEntries(entries).catch(error => this.setStatus("Cloud save failed", error));
  },

  async saveEntries(entries, { skipInit = false } = {}) {
    if (!entries.length) return;
    if (!skipInit) await this.init();
    if (!this.client || !this.user) return;

    const now = new Date().toISOString();
    const rows = entries
      .filter(([key]) => this.keys.includes(key))
      .map(([key, value]) => ({
        user_id: this.user.id,
        key,
        value: value === undefined ? null : value,
        updated_at: now
      }));

    if (!rows.length) return;

    const { error } = await this.client
      .from(this.table)
      .upsert(rows, { onConflict: "user_id,key" });

    if (error) throw error;

    rows.forEach(row => {
      this.cloudKeys.add(row.key);
      this.clearDirty(row.key);
    });
    this.lastSyncedAt = Date.now();
    this.setStatus(this.formatSyncedStatus("Synced"));
  },

  async saveNow(key, value, { skipInit = false } = {}) {
    if (!this.keys.includes(key)) return;
    return this.saveEntries([[key, value]], { skipInit });
  },

  async clearCloud() {
    await this.init();
    if (!this.client || !this.user) return;

    const { error } = await this.client
      .from(this.table)
      .delete()
      .eq("user_id", this.user.id)
      .in("key", this.keys);

    if (error) throw error;
    this.cloudKeys.clear();
    this.pendingSaves.clear();
    this.clearAllDirty();
    this.setStatus("Cloud data cleared");
  }
};
