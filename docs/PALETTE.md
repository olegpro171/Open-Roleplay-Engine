# Interface palette

## Approval and lock

The user visually approved Dark, Light and Midnight Black on 2026-10-26. The approval includes base colors and derived shades, including the Light status/meter/legend refinements and theme speech defaults. Current approved values live in `src/web/styles/palette.css` and `tests/fixtures/approved-dark-palette.json` / `theme-palettes.json`; those files are the exact baseline, not values to reconstruct from a historical narrative. Twenty is the original Dark base count, not a quota for other themes.

- Reuse semantic roles and centralize all definitions/derivations in the palette. No raw component literals or local mixes.
- Obtain explicit user agreement for new colors/shades, changed base/derived values, aliases that change color, mix ratios or expanded exceptions. Existing authorization in the current task counts.
- A meaningful new alias to an approved role is allowed without changing color. Avoid component-specific shade variants.
- Preserve baseline fixtures and palette guards. Update them only for an agreed appearance change; never regenerate/weaken them merely to pass a check.
- Authorization for another theme does not authorize changing approved themes. Preserve semantic status, difference and allocation meanings as well as non-color labels/borders.

Dark pairs peach Character speech with pale blue Persona speech. Light pairs chestnut Character speech with slate blue Persona speech. Midnight Black uses pure-black ordinary surfaces and neutral decoration/controls/speech, preserving meaningful status/difference/category hues and explicit user colors. Theme speech defaults yield to explicit application overrides, then Character/Persona overrides. Seed each speaker’s override from its own role.

Porcelain is Midnight Black’s light counterpart. Its burgundy accent and warm-white surfaces distinguish it from Light, while shared status and allocation hues retain their meanings.

## Ownership

Define colors and derivations in the shared stylesheet. Component CSS and editors consume semantic roles. Use distinct roles for distinct meanings even when their current colors coincide. Aliasing an approved value for a new meaning is permitted. A new mix requires approval because it introduces a shade. The stylesheet and fixtures own the exact values. [Palette](../src/web/styles/palette.css), [Dark baseline](../tests/fixtures/approved-dark-palette.json), [Theme baselines](../tests/fixtures/theme-palettes.json)

Opaque `color-mix(in srgb, ...)` roles produce surfaces, borders and text shades;
their contrast does not depend on what happens to be behind them. Alpha is reserved
for intentional overlays, shadows, image-tool guides and subtle highlights. Whole
element opacity retains its existing disabled-state behavior; do not use it to
derive a background because it also fades the content.

Turn actions, Chat details navigation, Library and Settings category selectors,
Library secondary/quiet actions and the picture viewer close control share one
explicit palette hover rule using `--surface-raised`. Category navigation has no
separate hover fill; the selected Library category keeps its persistent accent
background, border and text, including while hovered. The shared rule
disables the generic button brightness filter so the approved fill is displayed
directly. In Light, brightening that fill would nearly match the page and removing
the filter before the background transition ends would produce a dark flash.

Use the same allocation and diff roles across views. Supplement memory states with labels, borders or patterns so their meaning survives a color change.

## Boundaries and exceptions

- **Saved speech colors:** application and Character/Persona overrides
  remain user data and retain their exact saved values. Null application defaults
  now follow the active theme’s speech roles; explicit application colors can be
  cleared using the theme-color actions in Chat appearance. Card overrides retain
  precedence. New installations follow the theme; legacy saved colors, including
  the old default blue, remain overrides until explicitly cleared.
- **Color picker:** preset swatches and HSL channel gradients represent selectable
  user colors. Their data declarations are excluded from the UI-literal guard;
  the picker's frame, labels, buttons, borders and errors still use palette roles.
- **Images and masks:** imported images, generated icon artwork, the send-icon SVG
  mask and the checkbox mask are not recolored as palette definitions. Black in a
  mask controls alpha only. Image crop grids and slider-thumb rings use explicit
  shared roles based on black/white to remain visible over arbitrary content.
- **Initial browser chrome:** `index.html` and `public/site.webmanifest` retain
  their dark fallback header/page values, checked by the guard. The server injects
  the saved theme into the HTML root before CSS loads, including at login; the
  browser updates theme-color from the active chrome role on startup and live
  changes. The install manifest and touch icon follow the installation's icon preference. [Icon artwork](../artwork/README.md)

- **System accessibility colors:** `Highlight`, `HighlightText`, `currentColor`,
  `transparent` and inherited colors retain their CSS meaning. The Story composer
  pairs the system selection background and text colors so a saved speech color
  cannot hide selected text. Do not replace forced-colors support with a palette literal.

Theme selection and application speech overrides are installation preferences. Preserve previously saved overrides and revisions across upgrades. A failed save keeps the last committed settings and recoverable local edits.

## Verification and acceptance

`npm test -- tests/palette.test.ts tests/appearance.test.ts` checks centralized literals, base and derived
definition changes, local component mixes, reference resolution and initial browser
colors. The lock permits new aliases to approved roles but rejects new shades,
changed ratios, removed approved roles and duplicate definitions. Formatting-only
whitespace changes do not change the approved values. This is an accidental-regression
guard, not a general CSS parser or security boundary. Do not bypass it by encoding
colors, using named colors or expanding exceptions without user agreement.

Inspect affected surfaces in every shipped theme at desktop and phone sizes, including both sides of changed breakpoints. Apply the repository’s [verification rules](../AGENTS.md#verification-requirements). For a palette-wide change, cover the following surfaces and states.

- Login; Story with ordinary prose, speech, links, code, tables and streaming text.
- Header/sidebar navigation, Chat details, composer, turn controls and tooltips.
- Every Library category and editor, menus, dropdowns and picture/crop controls.
- All Settings sections, color picker, backup inspection and confirmations.
- Memory's active, retained, manually corrected, stale, preparing and deleting
  states; allocations and request inspection; additions/removals in repair review.
- Hover, keyboard focus, selected, disabled, loading and error/retry states.

The [theme workflows](../tests/browser/themes.spec.ts) exercise saved preferences and rendering. Keep user visual approval and actual-device observations distinct from automated results.
