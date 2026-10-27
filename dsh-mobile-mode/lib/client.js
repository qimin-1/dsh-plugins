/**
 * dsh-mobile-mode — client half.
 *
 * Registers one component into the root-scoped `shell.overlay` slot (empty in the
 * default composition). That component:
 *   - injects the phone CSS (all rules live under `@media (max-width: 767px)`,
 *     so the desktop layout is untouched);
 *   - renders the half-circle drawer handle on the left edge and the scrim;
 *   - drives the *core* sidebar's own expand/collapse control, so the drawer
 *     always shows the real sidebar (conversation list, workspaces, panels) and
 *     the layout state stays owned by ui-layout's store.
 *
 * No core source file is modified, so DSH upgrades cannot drop the patch.
 */
window.__ModuleLoader__.load({
  id: "dsh-mobile-mode",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const React = require("react");
    const h = React.createElement;
    const inject = ["slots"];

    const MOBILE_MAX = 767;
    const OPEN_ATTR = "data-dsh-mobile-drawer";
    const FRAME_ATTR = "data-dsh-mobile";

    const CSS = `
/* ===== dsh-mobile-mode =====
   Phone layout (viewport < 768px): the three-column shell becomes one column;
   the sidebar leaves the grid and becomes a slide-in drawer, so the
   conversation keeps the whole width. Everything >= 768px is untouched.

   Themes keep ownership: only semantic aliases are used, with neutral fallbacks
   for the first paint before ui-theme applies its tokens. */
@media (max-width: 767px) {
  /* Single column. AppFrame writes its tracks inline, hence !important here. */
  [data-dsh-mobile] { grid-template-columns: minmax(0, 1fr) !important; }

  /* The sidebar column is out of the flow by default. */
  [data-dsh-mobile] [class*="sidebarCol"] { display: none !important; }

  /* Open state: the same column becomes a fixed overlay drawer. Its content is
     the core sidebar (the plugin clicked the core expand control first). */
  html[data-dsh-mobile-drawer="open"] [data-dsh-mobile] [class*="sidebarCol"] {
    display: block !important;
    position: fixed !important;
    top: 0;
    bottom: 0;
    left: 0;
    width: 280px;
    max-width: 85vw;
    z-index: 45;
    box-shadow: 4px 0 24px rgba(0, 0, 0, 0.25);
    background: var(--dsw-specific-sidebar-fill, #ffffff);
    animation: dsh-mobile-drawer-in var(--ds-transition-duration-slow, 180ms) var(--ds-ease-in-out, ease);
  }

  /* Column drag handles make no sense on a phone. */
  [data-dsh-mobile] [data-side] { display: none !important; }

  /* The core ships an edge strip button for re-expanding a collapsed sidebar.
     Stretched across a one-column grid it becomes a full-width bar, and the
     handle below already covers that job. Only the frame's own direct child is
     matched, so the plugin's handle (inside the overlay layer) is untouched. */
  [data-dsh-mobile] > button { display: none !important; }

  /* Scrim between the drawer and the conversation. */
  .dsh-mobile-scrim {
    position: fixed;
    inset: 0;
    z-index: 44;
    background: rgba(0, 0, 0, 0.4);
    animation: dsh-mobile-fade-in var(--ds-transition-duration-slow, 180ms) var(--ds-ease-in-out, ease);
  }

  /* Half-circle tab on the left edge: the way into the drawer. */
  .dsh-mobile-handle {
    position: fixed;
    top: 50%;
    left: 0;
    transform: translateY(-50%);
    z-index: 30;
    display: flex;
    align-items: center;
    justify-content: center;
    width: 22px;
    height: 44px;
    padding: 0 0 0 4px;
    border: 0.5px solid var(--dsw-alias-border-l2-darkmode-thin, rgba(0, 0, 0, 0.15));
    border-left: none;
    border-radius: 0 22px 22px 0;
    background: var(--dsw-alias-button-floating-fill, rgba(255, 255, 255, 0.92));
    color: var(--dsw-alias-label-secondary, #666666);
    cursor: pointer;
    -webkit-tap-highlight-color: transparent;
    touch-action: manipulation;
  }

  .dsh-mobile-handle:hover {
    background: var(--dsw-alias-button-floating-hover, rgba(240, 240, 240, 0.95));
    color: var(--dsw-alias-label-primary, #111111);
  }

  /* Settings modal: full-screen panel, nav becomes horizontal tabs on top.
     Anchored on the panel's stable data attribute; the panel's internals are
     nav (tabs) + one content div (header/actions + options). */
  [data-shortcut-modal="settings"] {
    width: 100vw !important;
    max-width: 100vw !important;
    height: 100vh !important;
    height: 100dvh !important;
    border-radius: 0 !important;
    flex-direction: column !important;
  }

  [data-shortcut-modal="settings"] > nav {
    flex: none !important;
    flex-direction: row !important;
    align-items: center !important;
    gap: 4px !important;
    width: 100% !important;
    padding: 10px 12px 6px !important;
    overflow-x: auto !important;
    border-bottom: 0.5px solid var(--dsw-alias-border-l3, rgba(0, 0, 0, 0.08)) !important;
  }

  [data-shortcut-modal="settings"] > nav > div { flex: none !important; }
  [data-shortcut-modal="settings"] > nav > div:last-child {
    flex-direction: row !important;
    gap: 4px !important;
  }

  [data-shortcut-modal="settings"] > nav button {
    height: 36px !important;
    padding: 6px 12px !important;
    white-space: nowrap !important;
  }

  [data-shortcut-modal="settings"] > div {
    flex: 1 !important;
    min-height: 0 !important;
  }

  [data-shortcut-modal="settings"] > div > div:last-child {
    padding: 0 16px 16px !important;
  }
}

@media (min-width: 768px) {
  .dsh-mobile-handle,
  .dsh-mobile-scrim {
    display: none !important;
  }
}

@keyframes dsh-mobile-drawer-in {
  from { transform: translateX(-100%); }
  to { transform: none; }
}

@keyframes dsh-mobile-fade-in {
  from { opacity: 0; }
  to { opacity: 1; }
}

@media (prefers-reduced-motion: reduce) {
  html[data-dsh-mobile-drawer="open"] [data-dsh-mobile] [class*="sidebarCol"],
  .dsh-mobile-scrim {
    transition: none;
    animation: none;
  }
}
`;

    const isMobile = () => window.matchMedia("(max-width: " + MOBILE_MAX + "px)").matches;

    /** The shell frame that owns the grid (the overlay layer's direct parent). */
    function frameEl() {
      const overlay = document.querySelector("[data-shell-overlay]");
      return overlay ? overlay.parentElement : null;
    }

    /** Click the core sidebar's own open/collapse control. */
    function coreToggle(kind) {
      const col = document.querySelector('[class*="sidebarCol"]');
      if (!col) return false;
      const want = kind === "open"
        ? /打开侧边栏|open sidebar/i
        : /收起侧边栏|collapse sidebar/i;
      const buttons = Array.prototype.slice.call(col.querySelectorAll("button[aria-label]"));
      const hit = buttons.find((b) => want.test(b.getAttribute("aria-label") || ""));
      if (hit && typeof hit.click === "function") {
        hit.click();
        return true;
      }
      return false;
    }

    function MobileShell() {
      const [open, setOpen] = React.useState(false);

      // Mark the frame while the viewport is phone-sized; the CSS keys off it.
      React.useEffect(() => {
        const sync = () => {
          const el = frameEl();
          if (!el) return;
          if (isMobile()) el.setAttribute(FRAME_ATTR, "");
          else el.removeAttribute(FRAME_ATTR);
        };
        sync();
        const mq = window.matchMedia("(max-width: " + MOBILE_MAX + "px)");
        if (typeof mq.addEventListener === "function") mq.addEventListener("change", sync);
        return () => {
          if (typeof mq.removeEventListener === "function") mq.removeEventListener("change", sync);
          const el = frameEl();
          if (el) el.removeAttribute(FRAME_ATTR);
        };
      }, []);

      // Publish the open state for the CSS; clear it on unmount.
      React.useEffect(() => {
        const root = document.documentElement;
        if (open) root.setAttribute(OPEN_ATTR, "open");
        else root.removeAttribute(OPEN_ATTR);
        return () => root.removeAttribute(OPEN_ATTR);
      }, [open]);

      const openDrawer = React.useCallback(() => {
        coreToggle("open");
        setOpen(true);
      }, []);

      const closeDrawer = React.useCallback(() => {
        coreToggle("close");
        setOpen(false);
      }, []);

      // Picking a session inside the drawer dismisses it.
      React.useEffect(() => {
        if (!open) return;
        const col = document.querySelector('[class*="sidebarCol"]');
        if (!col) return;
        const onClick = (e) => {
          const target = e.target;
          if (!(target instanceof Element)) return;
          if (target.closest('[role="treeitem"], [data-session-item]')) closeDrawer();
        };
        col.addEventListener("click", onClick);
        return () => col.removeEventListener("click", onClick);
      }, [open, closeDrawer]);

      // Leaving phone width closes the drawer so the desktop layout is never
      // left in the narrow-expanded state by us.
      React.useEffect(() => {
        if (!open) return;
        const mq = window.matchMedia("(min-width: " + (MOBILE_MAX + 1) + "px)");
        const onChange = () => { if (mq.matches) closeDrawer(); };
        if (typeof mq.addEventListener === "function") mq.addEventListener("change", onChange);
        return () => {
          if (typeof mq.removeEventListener === "function") mq.removeEventListener("change", onChange);
        };
      }, [open, closeDrawer]);

      return h(
        React.Fragment,
        null,
        h("style", { "data-dsh-mobile-mode": "" }, CSS),
        open
          ? h("div", {
              className: "dsh-mobile-scrim",
              onClick: closeDrawer,
              "aria-hidden": "true",
            })
          : null,
        h(
          "button",
          {
            type: "button",
            className: "dsh-mobile-handle",
            "aria-label": "打开侧边栏",
            onClick: openDrawer,
          },
          h(
            "svg",
            {
              width: 14,
              height: 14,
              viewBox: "0 0 16 16",
              fill: "none",
              "aria-hidden": "true",
            },
            h("path", {
              d: "M6 3L11 8L6 13",
              stroke: "currentColor",
              strokeWidth: 1.8,
              strokeLinecap: "round",
              strokeLinejoin: "round",
            })
          )
        )
      );
    }

    function apply(ctx) {
      ctx.slots.inject("shell.overlay", () =>
        ctx.slots.register(
          { name: "shell.overlay", id: "mobile-mode", order: 100 },
          MobileShell
        )
      );
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});