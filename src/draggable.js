window.Aura = window.Aura || {};

Aura.draggable = {
  storageKey: "widgets-layout",
  unlocked: false,
  justDragged: false,
  layout: {},
  zIndex: 10,

  isDesktopLayout() {
    return typeof window !== "undefined" ? window.innerWidth > 1080 : true;
  },

  init(unlocked) {
    this.layout = Aura.storage.get(this.storageKey, {}) || {};
    this.cards = document.querySelectorAll(".widgets .card");
    this.container = document.querySelector(".dashboard");

    if (this.container) {
      this.container.style.position = "relative";
    }

    this.cards.forEach(card => {
      let handle;
      if (card.classList.contains("weather")) {
        handle = card;
      } else if (card.classList.contains("scratchpad")) {
        handle = card.querySelector("header");
      }
      if (handle) handle.classList.add("drag-handle");

      let resizer = card.querySelector(".resize-handle");
      if (!resizer) {
        resizer = document.createElement("div");
        resizer.className = "resize-handle";
        card.append(resizer);
      }

      this.bindDrag(card, handle);
      this.bindResize(card, resizer);
    });

    addEventListener("resize", () => this.applyAll());
    this.applyAll();
    this.toggle(unlocked);
  },

  reload(unlocked) {
    this.layout = Aura.storage.get(this.storageKey, {}) || {};
    this.unlocked = Boolean(unlocked);
    document.body.classList.toggle("widgets-unlocked", this.unlocked);
    this.applyAll();
  },

  clearCardStyles(card) {
    card.style.position = "";
    card.style.left = "";
    card.style.top = "";
    card.style.width = "";
    card.style.height = "";
    card.style.minHeight = "";
    card.style.zIndex = "";
    card.style.margin = "";
  },

  updateContainerMinHeight() {
    if (!this.container) return;
    if (!this.isDesktopLayout()) {
      this.container.style.minHeight = "";
      return;
    }
    let maxBottom = 0;
    this.cards?.forEach(card => {
      if (card.style.position === "absolute" && !card.hidden) {
        const top = parseFloat(card.style.top) || 0;
        const height = card.offsetHeight || parseFloat(card.style.height) || parseFloat(card.style.minHeight) || 0;
        maxBottom = Math.max(maxBottom, top + height);
      }
    });
    this.container.style.minHeight = maxBottom > 0 ? `${Math.ceil(maxBottom + 16)}px` : "";
  },

  applyAll() {
    if (!this.cards) return;
    if (!this.isDesktopLayout()) {
      this.cards.forEach(card => this.clearCardStyles(card));
      if (this.container) this.container.style.minHeight = "";
      return;
    }

    this.cards.forEach(card => {
      const bounds = this.layout[card.id];
      if (bounds && Number.isFinite(bounds.left) && Number.isFinite(bounds.top)) {
        this.applyLayout(card, bounds);
      } else {
        this.clearCardStyles(card);
      }
    });
    this.updateContainerMinHeight();
  },

  materializeAbsolute() {
    if (!this.isDesktopLayout() || !this.container) return false;
    const containerRect = this.container.getBoundingClientRect();
    if (containerRect.width === 0) return false;

    const toMeasure = [...this.cards].filter(card => !card.hidden && card.style.position !== "absolute");
    if (!toMeasure.length) return true;

    // Pass 1: measure all cards while still in normal grid flow.
    const measured = toMeasure.map(card => {
      const rect = card.getBoundingClientRect();
      return {
        card,
        left: Math.max(0, rect.left - containerRect.left),
        top: Math.max(0, rect.top - containerRect.top),
        width: rect.width,
        height: rect.height
      };
    }).filter(entry => entry.width > 0 && entry.height > 0);

    // Pass 2: apply absolute positioning using captured coordinates.
    measured.forEach(({ card, left, top, width, height }) => {
      const bounds = { left, top, width, height, zIndex: this.layout[card.id]?.zIndex || 10 };
      this.layout[card.id] = bounds;
      this.applyLayout(card, bounds);
    });
    this.updateContainerMinHeight();
    return true;
  },

  applyLayout(card, bounds) {
    if (!this.container) return;
    const containerWidth = this.container.clientWidth || this.container.getBoundingClientRect().width;
    const rawWidth = Number.isFinite(bounds.width) ? bounds.width : 280;
    const width = containerWidth > 0 ? Math.min(Math.max(220, rawWidth), containerWidth) : Math.max(220, rawWidth);
    const maxLeft = containerWidth > 0 ? Math.max(0, containerWidth - width) : Math.max(0, bounds.left);
    const left = Math.min(Math.max(0, bounds.left), maxLeft);
    const top = Math.max(0, bounds.top);

    card.style.position = "absolute";
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
    card.style.width = `${width}px`;
    if (card.id === "weather") {
      card.style.height = "auto";
      card.style.minHeight = `${Math.max(120, bounds.height || 156)}px`;
    } else if (Number.isFinite(bounds.height)) {
      card.style.height = `${Math.max(120, bounds.height)}px`;
      card.style.minHeight = "";
    }
    card.style.zIndex = bounds.zIndex || 10;
    card.style.margin = "0";
  },

  saveLayout() {
    Aura.storage.set(this.storageKey, this.layout);
  },

  resetLayout() {
    this.layout = {};
    this.saveLayout();
    this.cards?.forEach(card => this.clearCardStyles(card));
    if (this.container) this.container.style.minHeight = "";
  },

  toggle(unlocked) {
    this.unlocked = Boolean(unlocked);
    document.body.classList.toggle("widgets-unlocked", this.unlocked);
  },

  bindDrag(card, handle) {
    let isDragging = false;
    let didDrag = false;
    let startX, startY, initialLeft, initialTop;

    handle?.addEventListener("pointerdown", e => {
      if (!this.unlocked || !this.isDesktopLayout()) return;
      const closestInteractive = e.target.closest("button, input, textarea, a");
      if (closestInteractive && closestInteractive !== card) return;

      if (card.style.position !== "absolute") {
        if (!this.materializeAbsolute()) return;
      }

      isDragging = true;
      didDrag = false;
      startX = e.clientX;
      startY = e.clientY;
      initialLeft = parseFloat(card.style.left) || 0;
      initialTop = parseFloat(card.style.top) || 0;

      this.zIndex++;
      card.style.zIndex = this.zIndex;

      handle.setPointerCapture(e.pointerId);
      e.preventDefault();
    });

    handle?.addEventListener("pointermove", e => {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (Math.hypot(dx, dy) > 4) didDrag = true;

      const containerWidth = this.container?.clientWidth || 0;
      const cardWidth = card.offsetWidth || parseFloat(card.style.width) || 280;
      const maxLeft = containerWidth > 0 ? Math.max(0, containerWidth - cardWidth) : initialLeft + dx;
      const newLeft = Math.min(Math.max(0, initialLeft + dx), maxLeft);
      const newTop = Math.max(0, initialTop + dy);

      card.style.left = `${newLeft}px`;
      card.style.top = `${newTop}px`;
      this.updateContainerMinHeight();
    });

    const stopDrag = () => {
      if (!isDragging) return;
      isDragging = false;
      if (didDrag) {
        this.justDragged = true;
        setTimeout(() => { this.justDragged = false; }, 0);
        this.layout[card.id] = {
          ...this.layout[card.id],
          left: parseFloat(card.style.left) || 0,
          top: parseFloat(card.style.top) || 0,
          width: parseFloat(card.style.width) || card.offsetWidth,
          height: card.id === "weather"
            ? (parseFloat(card.style.minHeight) || card.offsetHeight)
            : (parseFloat(card.style.height) || card.offsetHeight),
          zIndex: this.zIndex
        };
        this.saveLayout();
      }
      this.updateContainerMinHeight();
    };

    handle?.addEventListener("pointerup", stopDrag);
    handle?.addEventListener("pointercancel", stopDrag);
  },

  bindResize(card, resizer) {
    let isResizing = false;
    let startX, startY, initialWidth, initialHeight;

    resizer.addEventListener("pointerdown", e => {
      if (!this.unlocked || !this.isDesktopLayout()) return;
      if (card.style.position !== "absolute") {
        if (!this.materializeAbsolute()) return;
      }

      isResizing = true;
      startX = e.clientX;
      startY = e.clientY;
      initialWidth = parseFloat(card.style.width) || card.offsetWidth;
      initialHeight = card.id === "weather"
        ? (parseFloat(card.style.minHeight) || card.offsetHeight)
        : (parseFloat(card.style.height) || card.offsetHeight);

      this.zIndex++;
      card.style.zIndex = this.zIndex;

      resizer.setPointerCapture(e.pointerId);
      e.preventDefault();
      e.stopPropagation();
    });

    resizer.addEventListener("pointermove", e => {
      if (!isResizing) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const containerWidth = this.container?.clientWidth || 0;
      const left = parseFloat(card.style.left) || 0;
      const maxWidth = containerWidth > 0 ? Math.max(220, containerWidth - left) : Infinity;
      const newWidth = Math.min(Math.max(220, initialWidth + dx), maxWidth);
      const newHeight = Math.max(120, initialHeight + dy);

      card.style.width = `${newWidth}px`;
      if (card.id === "weather") {
        card.style.height = "auto";
        card.style.minHeight = `${newHeight}px`;
      } else {
        card.style.height = `${newHeight}px`;
      }
      this.updateContainerMinHeight();
    });

    const stopResize = () => {
      if (!isResizing) return;
      isResizing = false;
      this.layout[card.id] = {
        ...this.layout[card.id],
        left: parseFloat(card.style.left) || 0,
        top: parseFloat(card.style.top) || 0,
        width: parseFloat(card.style.width) || card.offsetWidth,
        height: card.id === "weather"
          ? (parseFloat(card.style.minHeight) || card.offsetHeight)
          : (parseFloat(card.style.height) || card.offsetHeight),
        zIndex: this.zIndex
      };
      this.saveLayout();
      this.updateContainerMinHeight();
    };

    resizer.addEventListener("pointerup", stopResize);
    resizer.addEventListener("pointercancel", stopResize);
  }
};
