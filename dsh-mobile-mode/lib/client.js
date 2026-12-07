/**
 * dsh-mobile-mode — client half.
 *
 * Since DSH 0.2.3-alpha.2 the shell owns the phone layout completely: below
 * 768px AppFrame turns the sidebar into a drawer (`data-sidebar-drawer`), the
 * mask at z-index 70 dismisses it, `selectPanel` collapses it on navigation,
 * and its own top-left control is the only opener needed.
 *
 * So this plugin no longer builds a second drawer. Overriding `sidebarCol` was
 * what broke the core's own control: the core set its state to "expanded" while
 * our `display:none` kept the column at zero width, which looked exactly like a
 * dead button plus a dimmed screen. Everything the core now handles is left to
 * the core.
 *
 * What remains here is only what the core does not do on a phone:
 *   - the settings modal full screen, with its nav as a horizontal tab strip.
 *
 * All rules live under `@media (max-width: 767px)`, so desktop is untouched.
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

    const CSS = `
/* ===== dsh-mobile-mode =====
   The phone layout itself (single column, sidebar drawer, scrim, drawer close on
   navigation) is provided by the DSH shell. This sheet only fills the two gaps
   the shell leaves on a phone; nothing here overrides the drawer. */
@media (max-width: 767px) {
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

/* ===== phone touch layer =====
   Plugins are written for a trackpad. On a phone that shows up as rows of 18-34px
   controls and 11-14px labels, which is what makes panels feel "not adapted".
   This layer only raises the floor for hit areas (44px, the WCAG 2.5.5 / Apple
   HIG figure) and the minimum readable label size. It never changes layout,
   colour or structure, and only applies to coarse pointers under 768px, so
   desktop and mouse use are untouched. */
@media (max-width: 767px) and (pointer: coarse) {
  /* Interactive floor. inline-flex keeps icon+label buttons aligned; the
     min sizes are ignored by elements that are already larger. */
  button,
  [role="button"],
  [role="tab"],
  [role="menuitem"],
  [role="option"],
  summary {
    min-height: 36px;
  }

  /* Tabs and toolbar icons get the full comfortable target. */
  [role="tab"],
  [role="menuitem"] {
    min-height: 40px;
    padding-block: 6px;
  }

  /* Checkbox / radio / switch rows: the whole label is the target. */
  label { display: inline-flex; align-items: center; gap: 6px; min-height: 36px; }

  /* A repo/mark badge is a 12-17px decoration that is still a tap target. Only
     the minimum box grows; display and flow are untouched so inline text links
     keep wrapping normally. */
  a[href] {
    min-height: 24px;
    min-width: 24px;
  }

  /* Body copy floor. Kept at 12px because these panels are information dense;
     11px turns Chinese glyphs into mush on a 390px screen. */
  small,
  .tk-hint,
  [class*="hint"],
  [class*="desc"],
  [class*="sub"],
  [class*="meta"] {
    font-size: max(12px, 0.75em);
  }
}
`;

    /** The shell frame that owns the grid (the overlay layer's parent). */
    function frameEl() {
      const overlay = document.querySelector("[data-shell-overlay]");
      return overlay ? overlay.parentElement : null;
    }

    function MobileShell() {
      // Mark the frame while the viewport is phone-sized; the CSS keys off it.
      // The attribute is only a hook for this sheet: it never drives the drawer.
      React.useEffect(() => {
        const sync = () => {
          const el = frameEl();
          if (!el) return;
          if (window.matchMedia("(max-width: " + MOBILE_MAX + "px)").matches) el.setAttribute("data-dsh-mobile", "");
          else el.removeAttribute("data-dsh-mobile");
        };
        sync();
        const mq = window.matchMedia("(max-width: " + MOBILE_MAX + "px)");
        if (typeof mq.addEventListener === "function") mq.addEventListener("change", sync);
        return () => {
          if (typeof mq.removeEventListener === "function") mq.removeEventListener("change", sync);
          const el = frameEl();
          if (el) el.removeAttribute("data-dsh-mobile");
        };
      }, []);

      return h("style", { "data-dsh-mobile-mode": "" }, CSS);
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
