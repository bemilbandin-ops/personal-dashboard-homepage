window.Aura = window.Aura || {};

Aura.launcher = {
  urlFor(target) {
    if (!Aura.launcherToken) return "";
    const bytes = new TextEncoder().encode(target);
    const encoded = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    return `aura-launch://open?token=${encodeURIComponent(Aura.launcherToken)}&target=${encoded}`;
  }
};

Aura.shortcuts = {
  items: [],
  editingId: null,
  validIcons: ["cloud", "code", "play", "headphones", "mail", "design", "home", "spark", "folder", "help", "flag", "note", "clock"],
  validColors: ["neutral", "red", "green", "blue", "purple"],
  normalizeTarget(target, type = "web") {
    const raw = typeof target === "string" ? target.trim() : "";
    if (!raw) return "";
    if (type === "windows") {
      return raw.replace(/^"(.*)"$/, "$1").trim();
    }
    if (/\s/.test(raw)) return "";
    if (/^(?:javascript|data|vbscript):/i.test(raw)) return "";
    if (raw.startsWith("//")) {
      const candidate = `https:${raw}`;
      if (typeof URL === "function") {
        try {
          return new URL(candidate).hostname ? candidate : "";
        } catch {
          return "";
        }
      }
      return /^\/\/[^\s/?#]+/.test(raw) ? candidate : "";
    }
    if (/^https?:\/\//i.test(raw)) {
      if (typeof URL === "function") {
        try {
          return new URL(raw).hostname ? raw : "";
        } catch {
          return "";
        }
      }
      return /^https?:\/\/[^\s/?#]+/i.test(raw) ? raw : "";
    }
    if (/^(?:localhost|(?:\d{1,3}\.){3}\d{1,3})(?::\d{1,5})?(?:[/?#].*)?$/i.test(raw)) {
      return `http://${raw}`;
    }
    if (/^(?:[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?\.)+[a-z]{2,}(?::\d{1,5})?(?:[/?#].*)?$/i.test(raw)) {
      return `https://${raw}`;
    }
    if (/^[a-z][a-z\d+.-]*:/i.test(raw)) {
      return raw;
    }
    return "";
  },
  normalizeIcon(icon, type = "web") {
    const candidate = typeof icon === "string" ? icon.trim() : "";
    if (this.validIcons.includes(candidate)) return candidate;
    return type === "windows" ? "folder" : "cloud";
  },
  normalizeColor(color) {
    const candidate = typeof color === "string" ? color.trim() : "";
    return this.validColors.includes(candidate) ? candidate : "neutral";
  },
  normalize(items) {
    return (Array.isArray(items) ? items : []).map(item => {
      const type = item?.type === "windows" ? "windows" : "web";
      const rawTarget = typeof item?.target === "string" ? item.target.trim() : "";
      return {
        id: typeof item?.id === "string" && item.id.trim() ? item.id.trim() : crypto.randomUUID(),
        title: typeof item?.title === "string" ? item.title.trim() : "",
        type,
        target: this.normalizeTarget(rawTarget, type),
        showOnHome: item?.showOnHome !== false,
        icon: this.normalizeIcon(item?.icon, type),
        color: this.normalizeColor(item?.color)
      };
    }).filter(item => item.title && item.target);
  },
  load() {
    return this.normalize(Aura.storage.get("shortcuts", Aura.config.spaces));
  },
  save(items) {
    return Aura.storage.set("shortcuts", this.normalize(items));
  },
  validate(item) {
    if (!item?.title?.trim()) return false;
    const type = item?.type === "windows" ? "windows" : "web";
    const normalized = this.normalizeTarget(item?.target, type);
    if (!normalized) return false;
    return type === "windows"
      ? /^[a-z]:[\\/].*\.(?:exe|lnk)$/i.test(normalized)
      : true;
  },
  upsert(input) {
    if (!this.validate(input)) return input.type === "windows"
      ? "Enter a name and an absolute .exe or .lnk path."
      : "Enter a name and a valid URL (like google.com) or app link.";
    const record = this.normalize([{ ...input, id: this.editingId || crypto.randomUUID() }])[0];
    const nextItems = this.editingId
      ? this.items.map(item => item.id === this.editingId ? record : item)
      : [...this.items, record];
    if (!this.save(nextItems)) return "Could not save shortcut.";
    this.items = nextItems;
    this.editingId = null;
    this.renderAll();
    return "";
  },
  remove(id) {
    this.items = this.items.filter(item => item.id !== id);
    if (this.editingId === id) this.clearEditor();
    this.save(this.items);
    this.renderAll();
  },
  homeItems() {
    return this.items.filter(item => item.showOnHome);
  },
  targetFor(item) {
    if (item.type === "windows") return Aura.launcher?.urlFor?.(item.target) || "";
    return item.target;
  },
  renderHome() {
    const root = document.getElementById("spaces");
    root.replaceChildren();
    this.homeItems().forEach(item => {
      const href = this.targetFor(item);
      const card = document.createElement(href ? "a" : "div");
      const color = this.normalizeColor(item.color);
      card.className = "space-card" + (color !== "neutral" ? " " + color : "");
      if (href) card.href = href;
      const mark = document.createElement("span");
      const iconName = this.normalizeIcon(item.icon, item.type);
      const hrefIcon = Aura.iconHref ? Aura.iconHref(iconName) : `#default-i-${iconName}`;
      mark.innerHTML = `<svg aria-hidden="true"><use href="${hrefIcon}"/></svg>`;
      const title = document.createElement("b");
      title.textContent = item.title;
      card.append(mark, title);
      if (!href) {
        const note = document.createElement("small");
        note.textContent = "Install launcher";
        card.append(note);
      }
      root.append(card);
    });
    const add = document.createElement("button");
    add.type = "button";
    add.className = "space-card add-card";
    add.setAttribute("aria-label", "Add shortcut");
    const mark = document.createElement("span");
    mark.textContent = "+";
    const label = document.createElement("b");
    label.textContent = "Add Shortcut";
    add.append(mark, label);
    add.addEventListener("click", () => {
      this.clearEditor();
      const dialog = document.getElementById("settings-dialog");
      if (Aura.openSettings) Aura.openSettings();
      else if (!dialog.open) dialog.showModal();
      requestAnimationFrame(() => {
        const input = document.getElementById("shortcut-title");
        input?.scrollIntoView({ behavior: "smooth", block: "center" });
        input?.focus();
      });
    });
    root.append(add);
  },
  renderLibrary() {
    const query = document.getElementById("library-search").value.trim().toLowerCase();
    for (const type of ["web", "windows"]) {
      const root = document.getElementById(`library-${type}`);
      root.replaceChildren();
      const heading = document.createElement("h3");
      heading.textContent = type === "web" ? "Web" : "Windows apps";
      root.append(heading);
      const matches = this.items.filter(item => item.type === type && `${item.title} ${item.target}`.toLowerCase().includes(query));
      if (!matches.length) {
        const empty = document.createElement("p");
        empty.className = "empty-state";
        empty.textContent = "No shortcuts.";
        root.append(empty);
      }
      matches.forEach(item => {
        const href = this.targetFor(item);
        const card = document.createElement(href ? "a" : "div");
        card.className = "library-shortcut";
        if (href) card.href = href;
        const title = document.createElement("strong");
        title.textContent = item.title;
        const target = document.createElement("small");
        target.textContent = href ? item.target : "Install launcher";
        card.append(title, target);
        root.append(card);
      });
    }
  },
  renderSettings() {
    const root = document.getElementById("shortcut-settings-list");
    root.replaceChildren();
    this.items.forEach(item => {
      const row = document.createElement("div");
      row.className = "shortcut-settings-row";
      row.classList.toggle("is-editing", item.id === this.editingId);
      const details = document.createElement("span");
      const title = document.createElement("b");
      title.textContent = item.title;
      const target = document.createElement("small");
      target.textContent = item.showOnHome ? item.target : `${item.target} · Library only`;
      details.append(title, target);
      const actions = document.createElement("span");
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit";
      edit.addEventListener("click", () => this.edit(item));
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Delete";
      remove.addEventListener("click", () => {
        if (confirm("Delete this shortcut?")) this.remove(item.id);
      });
      actions.append(edit, remove);
      row.append(details, actions);
      root.append(row);
    });
  },
  renderAll() {
    this.renderHome();
    this.renderLibrary();
    this.renderSettings();
  },
  reload() {
    this.items = this.load();
    this.editingId = null;
    this.renderAll();
    this.updatePreview();
  },
  updateTargetPlaceholder() {
    const type = document.getElementById("shortcut-type")?.value || "web";
    const targetInput = document.getElementById("shortcut-target");
    if (targetInput) {
      targetInput.placeholder = type === "windows" ? "C:\\Path\\App.exe" : "www.google.com or https://…";
    }
  },
  updatePreview() {
    const type = document.getElementById("shortcut-type")?.value || "web";
    const icon = this.normalizeIcon(document.getElementById("shortcut-icon")?.value, type);
    const color = this.normalizeColor(document.getElementById("shortcut-color")?.value);
    const preview = document.getElementById("shortcut-preview");
    if (!preview) return;

    preview.className = "shortcut-preview";
    if (color !== "neutral") {
      preview.classList.add(color);
    }

    const use = preview.querySelector("use");
    if (use) {
      const hrefIcon = Aura.iconHref ? Aura.iconHref(icon) : `#${Aura.storage.get("preferences", {}).iconset || "default"}-i-${icon}`;
      use.setAttribute("href", hrefIcon);
    }
  },
  edit(item) {
    this.editingId = item.id;
    document.getElementById("shortcut-title").value = item.title;
    document.getElementById("shortcut-type").value = item.type;
    document.getElementById("shortcut-target").value = item.target;
    document.getElementById("shortcut-home").checked = item.showOnHome;
    document.getElementById("shortcut-icon").value = this.normalizeIcon(item.icon, item.type);
    document.getElementById("shortcut-color").value = this.normalizeColor(item.color);
    document.getElementById("shortcut-error").textContent = "";
    const saveButton = document.getElementById("shortcut-save");
    if (saveButton) saveButton.textContent = "Update";
    this.updateTargetPlaceholder();
    this.updatePreview();
    this.renderSettings();
    const titleInput = document.getElementById("shortcut-title");
    titleInput?.scrollIntoView({ behavior: "smooth", block: "center" });
    titleInput?.focus();
  },
  clearEditor() {
    this.editingId = null;
    document.getElementById("shortcut-title").value = "";
    document.getElementById("shortcut-type").value = "web";
    document.getElementById("shortcut-target").value = "";
    document.getElementById("shortcut-home").checked = true;
    document.getElementById("shortcut-icon").value = "cloud";
    document.getElementById("shortcut-color").value = "neutral";
    document.getElementById("shortcut-error").textContent = "";
    const saveButton = document.getElementById("shortcut-save");
    if (saveButton) saveButton.textContent = "Add Shortcut";
    this.updateTargetPlaceholder();
    this.updatePreview();
    this.renderSettings();
  },
  init() {
    this.items = this.load();
    const saveButton = document.getElementById("shortcut-save");
    saveButton.addEventListener("click", () => {
      const error = this.upsert({
        title: document.getElementById("shortcut-title").value,
        type: document.getElementById("shortcut-type").value,
        target: document.getElementById("shortcut-target").value,
        showOnHome: document.getElementById("shortcut-home").checked,
        icon: document.getElementById("shortcut-icon").value,
        color: document.getElementById("shortcut-color").value
      });
      document.getElementById("shortcut-error").textContent = error;
      if (!error) this.clearEditor();
    });
    ["shortcut-title", "shortcut-target"].forEach(id => {
      document.getElementById(id)?.addEventListener("keydown", event => {
        if (event.key === "Enter" && !event.isComposing) {
          event.preventDefault();
          saveButton.click();
        }
      });
    });
    document.getElementById("shortcut-cancel").addEventListener("click", () => this.clearEditor());
    document.getElementById("shortcut-icon").addEventListener("change", () => this.updatePreview());
    document.getElementById("shortcut-color").addEventListener("change", () => this.updatePreview());
    document.getElementById("shortcut-type").addEventListener("change", (e) => {
      const iconSelect = document.getElementById("shortcut-icon");
      if (e.target.value === "windows") {
        if (iconSelect.value === "cloud") iconSelect.value = "folder";
      } else {
        if (iconSelect.value === "folder") iconSelect.value = "cloud";
      }
      this.updateTargetPlaceholder();
      this.updatePreview();
    });
    document.getElementById("library-search").addEventListener("input", () => this.renderLibrary());
    this.updateTargetPlaceholder();
    this.renderAll();
    this.updatePreview();
  }
};
