/** CC's `figures` package — the exact glyph set Claude Code renders with
 *  (pointer ❯, tick ✔, ballot-box checkboxes ☒/☐, arrows, bullet ●, warning ⚠).
 *  Re-exported straight from the npm dependency so lucky never drifts from
 *  CC's glyphs; the package is platform-aware and every glyph here renders
 *  correctly on the terminals lucky targets (Windows Terminal, macOS
 *  Terminal/iTerm, GNOME Terminal). Single source of truth for all UI
 *  components — changing a glyph means changing it for the whole TUI. */
import figures from "figures";

export { figures };

/** CC `constants/figures.BLACK_CIRCLE` — the worker-badge / loader bullet.
 *  npm `figures.bullet` is the same glyph ("●"); kept as a named constant for
 *  the call sites that import it directly. */
export const BLACK_CIRCLE = "●";
