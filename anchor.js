/**
 * Top-level anchor for the storyboard preset plugin.
 *
 * The preset definition lives in cordis.patch.yml; the four mode-scoped tools
 * (`storyboard_import`, `storyboard_probe`, `storyboard_frames`, `storyboard_crop`) are mounted from the preset's
 * `plugins` list and therefore only appear in storyboard mode.
 */
export function apply() {
  // Intentionally empty: this row exists so the plugin package is discoverable
  // on the plugins page with its icon, locale metadata and detail document.
}
