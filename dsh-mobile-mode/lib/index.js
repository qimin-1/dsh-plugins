/**
 * dsh-mobile-mode — server half.
 *
 * The plugin is client-only: `dsh.client` in package.json points the web host at
 * `lib/client.js`, which injects the mobile layout (single-column shell, slide-in
 * sidebar drawer, full-screen settings panel). No server behaviour is needed, so
 * this entry stays a no-op cordis plugin that only carries the bundle patch.
 */

export const name = "dsh-mobile-mode";

export function apply() {
  // Nothing to do on the server side.
}