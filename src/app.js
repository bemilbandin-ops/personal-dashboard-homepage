window.Aura = window.Aura || {};

(() => {
  const defaults = {
    is24Hour: Aura.config.clock.format === "24h",
    isCelsius: true,
    showWeather: true,
    showScratchpad: true,
    unlockWidgets: false,
    searchEngine: Aura.config.search.defaultEngine,
    iconset: "default"
  };
  const preferences = { ...defaults, ...Aura.storage.get("preferences", {}) };
  const savePreferences = () => {
    Aura.storage.set("preferences", preferences);
    syncSettings();
  };

  function resolveViewName(name) {
    return ["home", "productivity", "atmosphere", "library"].includes(name) ? name : "home";
  }
  function isEditableTarget(target) {
    return ["INPUT", "TEXTAREA", "SELECT"].includes(target?.tagName) || Boolean(target?.isContentEditable);
  }
  function showView(name) {
    const selected = resolveViewName(name);
    document.querySelectorAll("[data-view]").forEach(view => { view.hidden = view.dataset.view !== selected; });
    document.querySelectorAll("[data-view-target]").forEach(button => {
      button.classList.toggle("active", button.dataset.viewTarget === selected);
      if (button.classList.contains("active")) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    const nextHash = `#${selected}`;
    if (location.hash !== nextHash) history.replaceState(null, "", nextHash);
  }
  function showHashView() { showView(location.hash.slice(1) || "home"); }
  document.querySelectorAll("[data-view-target]").forEach(button =>
    button.addEventListener("click", () => showView(button.dataset.viewTarget))
  );
  showView(location.hash.slice(1) || "home");
  addEventListener("hashchange", showHashView);

  const dialog = document.getElementById("settings-dialog");
  let syncReadyPromise = null;
  let syncUnsubscribe = null;
  let syncPullUnsubscribe = null;

  function iconHref(name) {
    const iconset = preferences.iconset || "default";
    const clean = String(name || "")
      .replace(/^#(default-|radix-)/, "")
      .replace(/^#/, "")
      .replace(/^i-/, "");
    return `#${iconset}-i-${clean}`;
  }
  Aura.iconHref = iconHref;

  function setSyncStatus(message, isError = false) {
    const status = document.getElementById("sync-status");
    if (!status) return;
    status.textContent = message;
    status.classList.toggle("is-error", Boolean(isError));
  }

  function describeSyncError(error) {
    if (!error) return "Unknown error";
    if (typeof error === "string") return error;

    const parts = [error.message, error.code, error.details, error.hint]
      .filter(Boolean)
      .map(part => String(part).trim())
      .filter(Boolean);

    if (error?.code === "42501") {
      parts.push("Run supabase/user-settings.sql in Supabase SQL Editor to grant table access.");
    }

    return parts.length ? parts.join(" | ") : JSON.stringify(error);
  }

  function syncStateMessage() {
    const state = Aura.sync?.getState?.();
    if (!state?.configured) return "Sync not configured. This deployment does not contain the Supabase key.";
    if (state.lastError) return `${state.status}: ${describeSyncError(state.lastError)}`;
    return state.status || "Not signed in";
  }

  function refreshAccountUi({ preserveStatus = false } = {}) {
    const state = Aura.sync?.getState?.();
    const configured = Aura.sync?.isConfigured?.() === true;
    const user = Aura.sync?.getUser?.();
    const signedIn = Boolean(user);

    if (!preserveStatus) {
      setSyncStatus(syncStateMessage(), Boolean(state?.lastError));
    }
    [
      document.getElementById("login-email"),
      document.getElementById("login-password"),
      document.getElementById("login-button"),
      document.getElementById("signup-button")
    ].forEach(control => {
      if (control) control.disabled = !configured || signedIn;
    });

    if (signedIn && controls?.loginPassword) {
      controls.loginPassword.value = "";
    }

    const syncNowButton = document.getElementById("sync-now-button");
    if (syncNowButton) syncNowButton.hidden = !signedIn;

    const logoutButton = document.getElementById("logout-button");
    if (logoutButton) logoutButton.hidden = !signedIn;
  }

  function reloadSyncedState({ force = false } = {}) {
    Object.assign(preferences, defaults, Aura.storage.get("preferences", {}));
    syncSettings();
    applyIconset();
    Aura.widgets?.reload?.({ force });
    Aura.shortcuts?.reload?.();
    Aura.notes?.reload?.();
    Aura.productivity?.reload?.();
    Aura.atmosphere?.reload?.();
    Aura.weather?.reload?.();
    Aura.timeTools?.reload?.();
    Aura.draggable?.reload?.(preferences.unlockWidgets);
    applyIconset();
  }

  function bindSyncListeners() {
    if (!syncUnsubscribe && Aura.sync?.onChange) {
      syncUnsubscribe = Aura.sync.onChange(() => refreshAccountUi());
    }
    if (!syncPullUnsubscribe && Aura.sync?.onPull) {
      syncPullUnsubscribe = Aura.sync.onPull(detail => reloadSyncedState({ force: Boolean(detail?.force) }));
    }
  }

  async function ensureSyncReady() {
    bindSyncListeners();
    if (!syncReadyPromise) {
      syncReadyPromise = Promise.resolve(Aura.storage.ready?.()).then(() => {
        bindSyncListeners();
        if (Aura.sync?.isConfigured?.() && !Aura.sync?.client) {
          syncReadyPromise = null;
        }
        return Aura.sync;
      });
    }

    const sync = await syncReadyPromise;
    if (sync?.isConfigured?.() && !sync?.client) {
      syncReadyPromise = null;
    }
    refreshAccountUi();
    return sync;
  }

  function openSettings() {
    if (!dialog.open) dialog.showModal();
    ensureSyncReady().catch(error => setSyncStatus(`Cloud sync unavailable: ${describeSyncError(error)}`, true));
  }
  Aura.openSettings = openSettings;

  let isTimePickerActive = false;
  document.addEventListener("focusin", event => {
    if (event.target.tagName === "INPUT" && event.target.type === "time") {
      isTimePickerActive = true;
    }
  });
  document.addEventListener("focusout", event => {
    if (event.target.tagName === "INPUT" && event.target.type === "time") {
      setTimeout(() => {
        isTimePickerActive = false;
      }, 300);
    }
  });

  document.querySelectorAll("dialog").forEach(modal => {
    let isBackdropClick = false;
    modal.addEventListener("pointerdown", event => {
      isBackdropClick = (event.target === modal);
    });
    modal.addEventListener("click", event => {
      if (isTimePickerActive) return;
      if (document.activeElement && document.activeElement.type === "time") return;
      if (isBackdropClick && event.target === modal) {
        const panel = modal.querySelector("[data-dialog-panel]") || modal.firstElementChild;
        const rect = panel?.getBoundingClientRect();
        if (rect) {
          const outsidePanel = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
          if (outsidePanel) modal.close();
        }
      }
      isBackdropClick = false;
    });
  });

  document.querySelectorAll("[data-open-settings]").forEach(button => button.addEventListener("click", openSettings));
  Aura.shortcuts.init();
  Aura.productivity.init();
  Aura.timeTools.init();
  Aura.notes.init();
  Aura.draggable?.init?.(preferences.unlockWidgets);

  function ensureAccountSyncUi() {
    if (!document.querySelector('link[data-aura-sync-css="true"]')) {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = "src/sync.css?v=sync";
      link.dataset.auraSyncCss = "true";
      document.head.append(link);
    }

    if (document.getElementById("account-sync-title")) return;

    const visibleWidgets = document.querySelector(".settings-panel fieldset");
    if (!visibleWidgets) return;

    visibleWidgets.insertAdjacentHTML("afterend", `
      <section class="account-panel" aria-labelledby="account-sync-title">
        <h3 id="account-sync-title">Account sync</h3>
        <small>Sync preferences, shortcuts, notes, tasks, atmosphere, weather location, alarms and layout across devices.</small>
        <input id="login-email" name="email" type="email" autocomplete="email" placeholder="Email">
        <input id="login-password" name="password" type="password" autocomplete="current-password" placeholder="Password">
        <div class="account-actions">
          <button id="login-button" type="button">Log in</button>
          <button id="signup-button" type="button">Create account</button>
        </div>
        <p id="sync-status" role="status">Sync not loaded</p>
        <div class="account-actions">
          <button id="sync-now-button" type="button" hidden>Sync now</button>
          <button id="logout-button" type="button" hidden>Log out</button>
        </div>
      </section>
    `);
  }

  ensureAccountSyncUi();

  const controls = {
    clock: document.getElementById("setting-clock"),
    temp: document.getElementById("setting-temp"),
    engine: document.getElementById("setting-engine"),
    weather: document.getElementById("setting-weather"),
    scratchpad: document.getElementById("setting-scratchpad"),
    unlockWidgets: document.getElementById("setting-unlock-widgets"),
    iconset: document.getElementById("setting-iconset"),
    weatherLocation: document.getElementById("weather-location-input"),
    weatherLocationSave: document.getElementById("weather-location-save"),
    weatherLocationStatus: document.getElementById("weather-location-status"),
    loginEmail: document.getElementById("login-email"),
    loginPassword: document.getElementById("login-password"),
    loginButton: document.getElementById("login-button"),
    signupButton: document.getElementById("signup-button"),
    syncNowButton: document.getElementById("sync-now-button"),
    logoutButton: document.getElementById("logout-button")
  };
  const preferenceControls = [controls.clock, controls.temp, controls.engine, controls.weather, controls.scratchpad, controls.unlockWidgets, controls.iconset].filter(Boolean);

  function syncSettings() {
    controls.clock.checked = preferences.is24Hour;
    controls.temp.checked = preferences.isCelsius;
    controls.engine.value = preferences.searchEngine;
    controls.weather.checked = preferences.showWeather;
    controls.scratchpad.checked = preferences.showScratchpad;
    if (controls.unlockWidgets) controls.unlockWidgets.checked = preferences.unlockWidgets;
    if (controls.iconset) controls.iconset.value = preferences.iconset;
    if (controls.weatherLocation) controls.weatherLocation.value = Aura.weather?.getLocation?.().location || Aura.config.weather.location;
  }

  function getCredentials() {
    return {
      email: controls.loginEmail?.value.trim() || "",
      password: controls.loginPassword?.value || ""
    };
  }

  async function handleAuth(action) {
    const { email, password } = getCredentials();
    if (!email || !password) {
      setSyncStatus("Enter email and password.", true);
      refreshAccountUi({ preserveStatus: true });
      return;
    }

    if (controls.loginButton) controls.loginButton.disabled = true;
    if (controls.signupButton) controls.signupButton.disabled = true;

    try {
      setSyncStatus(action === "signUp" ? "Creating account…" : "Logging in…");
      const sync = await ensureSyncReady();
      if (!sync?.[action]) throw new Error("Cloud sync is unavailable.");
      await sync[action](email, password);
      reloadSyncedState({ force: true });
      refreshAccountUi();
    } catch (error) {
      const hasRecordedError = Boolean(Aura.sync?.getState?.()?.lastError);
      if (!hasRecordedError) {
        setSyncStatus(describeSyncError(error) || "Auth failed.", true);
      }
      refreshAccountUi({ preserveStatus: !hasRecordedError });
    }
  }

  async function handleSyncNow() {
    try {
      setSyncStatus("Syncing…");
      const sync = await ensureSyncReady();
      await sync?.syncNow?.();
      reloadSyncedState({ force: true });
      refreshAccountUi();
    } catch (error) {
      const hasRecordedError = Boolean(Aura.sync?.getState?.()?.lastError);
      if (!hasRecordedError) {
        setSyncStatus(describeSyncError(error) || "Sync failed.", true);
      }
      refreshAccountUi({ preserveStatus: !hasRecordedError });
    }
  }

  async function handleLogout() {
    try {
      setSyncStatus("Logging out…");
      const sync = await ensureSyncReady();
      await sync?.signOut?.();
      refreshAccountUi();
    } catch (error) {
      const hasRecordedError = Boolean(Aura.sync?.getState?.()?.lastError);
      if (!hasRecordedError) {
        setSyncStatus(describeSyncError(error) || "Logout failed.", true);
      }
      refreshAccountUi({ preserveStatus: !hasRecordedError });
    }
  }

  Aura.accountSignIn = () => handleAuth("signIn");
  Aura.accountSignUp = () => handleAuth("signUp");
  Aura.accountSyncNow = () => handleSyncNow();
  Aura.accountSignOut = () => handleLogout();

  controls.loginButton?.addEventListener("click", event => {
    event.preventDefault();
    handleAuth("signIn");
  });
  controls.signupButton?.addEventListener("click", event => {
    event.preventDefault();
    handleAuth("signUp");
  });
  [controls.loginEmail, controls.loginPassword].forEach(input => {
    input?.addEventListener("keydown", event => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        handleAuth("signIn");
      }
    });
  });
  controls.syncNowButton?.addEventListener("click", event => {
    event.preventDefault();
    handleSyncNow();
  });
  controls.logoutButton?.addEventListener("click", event => {
    event.preventDefault();
    handleLogout();
  });
  document.getElementById("reset-widget-layout")?.addEventListener("click", () => {
    Aura.draggable?.resetLayout?.();
  });
  dialog.querySelector("form")?.addEventListener("submit", event => {
    if (event.submitter?.value !== "close") {
      event.preventDefault();
    }
  });

  preferenceControls.forEach(control => control.addEventListener("change", () => {
    preferences.is24Hour = controls.clock.checked;
    preferences.isCelsius = controls.temp.checked;
    preferences.searchEngine = controls.engine.value;
    preferences.showWeather = controls.weather.checked;
    preferences.showScratchpad = controls.scratchpad.checked;
    preferences.unlockWidgets = controls.unlockWidgets?.checked || false;
    if (controls.iconset) preferences.iconset = controls.iconset.value;
    savePreferences();
    Aura.widgets.updateClock();
    Aura.widgets.renderWeather();
    Aura.widgets.applyVisibility();
    if (Aura.draggable) Aura.draggable.toggle(preferences.unlockWidgets);
    applyIconset();
  }));

  function applyIconset() {
    const iconset = preferences.iconset || "default";
    document.querySelectorAll("svg use").forEach(use => {
      const currentHref = use.getAttribute("href");
      if (currentHref && (currentHref.startsWith("#default-i-") || currentHref.startsWith("#radix-i-") || currentHref.startsWith("#i-"))) {
        const baseName = currentHref.replace(/^#(default-|radix-)/, "#");
        const cleanName = baseName.slice(1);
        use.setAttribute("href", `#${iconset}-${cleanName}`);
      }
    });
    document.body.classList.toggle("iconset-radix", iconset === "radix");
  }

  const iconsetObserver = new MutationObserver(mutations => {
    const iconset = preferences.iconset || "default";
    mutations.forEach(mutation => {
      mutation.addedNodes.forEach(node => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const uses = node.tagName === "use" ? [node] : node.querySelectorAll("use");
          uses.forEach(use => {
            const currentHref = use.getAttribute("href");
            if (currentHref && (currentHref.startsWith("#default-i-") || currentHref.startsWith("#radix-i-") || currentHref.startsWith("#i-"))) {
              const baseName = currentHref.replace(/^#(default-|radix-)/, "#");
              const cleanName = baseName.slice(1);
              use.setAttribute("href", `#${iconset}-${cleanName}`);
            }
          });
        }
      });
    });
  });
  iconsetObserver.observe(document.body, { childList: true, subtree: true });

  controls.weatherLocation?.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      controls.weatherLocationSave?.click();
    }
  });

  controls.weatherLocationSave?.addEventListener("click", async () => {
    const status = controls.weatherLocationStatus;
    try {
      if (status) status.textContent = "Updating location…";
      const result = await Aura.weather.setLocation(controls.weatherLocation.value);
      controls.weatherLocation.value = result.location.location;
      if (status) status.textContent = result.refreshed
        ? `Weather set to ${result.location.location}.`
        : "Location saved, but live weather is unavailable.";
    } catch (error) {
      if (status) status.textContent = error.message || "Could not update weather location.";
    }
  });

  document.getElementById("clock-toggle").addEventListener("click", () => Aura.timeTools.open());
  document.getElementById("weather").addEventListener("click", event => Aura.widgets.toggleForecast(event));
  document.getElementById("reset-data").addEventListener("click", async () => {
    if (confirm("Reset all Aura notes, alarms, focus history and preferences?")) {
      try {
        await ensureSyncReady();
        await Aura.storage.clear();
      } finally {
        location.reload();
      }
    }
  });
  document.addEventListener("keydown", event => {
    if (event.key === "Escape") {
      if (dialog.open) dialog.close();
      if (document.getElementById("time-tools-dialog")?.open) document.getElementById("time-tools-dialog").close();
    }
    if (event.key === "/" && resolveViewName(location.hash.slice(1)) === "home" && !isEditableTarget(event.target) && !dialog.open && !document.getElementById("time-tools-dialog")?.open) {
      event.preventDefault();
      document.getElementById("search-input").focus();
    }
  });

  syncSettings();
  applyIconset();
  refreshAccountUi();
  Aura.search.init(preferences);
  Aura.widgets.init(preferences, savePreferences);
  Aura.atmosphere.init(preferences);

  addEventListener("storage", event => {
    if (event.key && event.key.startsWith(Aura.storage.prefix) && event.key !== Aura.sync?.dirtyStorageKey) {
      reloadSyncedState();
    }
  });

  ensureSyncReady().catch(error => setSyncStatus(`Cloud sync unavailable: ${describeSyncError(error)}`, true));
})();
