'use strict';

// Prompt policy for the existing isolated, source-only player. This is guidance,
// not a sandbox, SDK implementation, or proof of visual/gameplay quality.
const CONTRACT_VERSION = '2.1.0';
const CONTRACT = [
  'KIRO MOG game design contract v2.1.',
  'Deliver a complete, polished, playable HTML5 mobile game, not a prototype or a website.',
  'Honor the requested mechanics, art direction, palette, typography, environment and controls. On refinement preserve working mechanics and requested design unless the creator asks to change them.',
  'Use a portrait 9:16 reference composition, but adapt to the actual available viewport including shorter and taller phones. Never force a fixed aspect ratio, stretch the board, clip essential controls or introduce page scrolling.',
  'Use a viewport meta tag, responsive layout, proportionate game objects, touch-friendly controls, and safe-area-aware spacing. Resize the canvas or layout when the viewport changes.',
  'Build one viewport-filling game root, not a centered article or a fixed-size demo card. Keep title, score and best score in one compact top HUD. Put start instructions in an overlay on the stage, not in space above it. Give the playable stage the available space after the HUD and controls; avoid a wide card max-width on the stage, tall headers, multiple toolbars or long prose.',
  'Concrete layout: html/body fill the viewport with zero margin; use a grid game root with height:100vh followed by height:100dvh, grid-template-rows:auto minmax(0,1fr) auto; give the stage min-width:0 and min-height:0. Keep controls in one compact row below the stage on phones. At short landscape sizes move the controls into an adjacent narrow column, keep the HUD compact, and let the stage occupy the rest.',
  'Board sizing must use the actual stage rectangle after HUD/controls, not the whole viewport or an independent 9:16 wrapper. For fixed-rule boards use the largest aspect-preserving board that fits both axes, centered on a continuous themed background. For runners use the open stage with readable obstacles and continuous scenery above/below the logical track. Do not let a canvas intrinsic size, default margin, or title wrapping reduce the usable board.',
  'Fit and play-test your design mentally against available viewport dimensions 320×568, 360×640, 393×852, 412×915, 768×1024 and short landscape 844×390. In compact height put controls beside the stage when practical rather than pushing them below the fold. All primary controls remain visible and tappable.',
  'The isolated WebView viewport already excludes native bars. Size the game host to that available viewport (100dvh with 100vh fallback, or use an observed host rectangle), and preserve readable touch controls, 44 CSS px targets, and 8 CSS px separation. Avoid double-counting safe-area or fixed pixel heights.',
  'Fit the playable area with aspect-preserving contain/letterbox, not cropping or stretching. For Canvas separate backing pixels from CSS dimensions, cap the device pixel ratio at 2, update on resize/orientation, and translate inputs using its active getBoundingClientRect and logical board dimensions. Resizing must preserve progress and focus.',
  'Make actual game actions usable with touch and keyboard. Support taps without hover-only logic; choose clear accessible names, non-colour-only feedback, readable labels and focused controls. Use requestAnimationFrame for continuous gameplay, throttle purely decorative effects, and honor reduced-motion without disabling the game.',
  'Make the game itself visually rich: cohesive backgrounds, depth, distinct readable objects, layered shadows or lighting, meaningful animations and satisfying input feedback. Choose an appropriate 2D or lightweight 2.5D rendering approach; do not force all games into the same theme.',
  'Use original procedural artwork, inline SVG markup, CSS, Canvas or embedded data assets within the existing source budget. Use original procedural or creator-provided art only with permission. No copied third-party artwork, external libraries, external URLs or remote resources.',
  'Include a clear objective, playable start state, meaningful score or progress, in-session best where applicable, pause/resume where appropriate, restart, and a real completion or game-over state. Keep game score separate from Kiro Coins.',
  'The existing Kiro host provides Close and Restart around the page. Do not add Kiro navigation, feed buttons, advertisements, cover upload or social controls inside gameplay.',
  'This runtime is isolated: use in-memory state only; no persistent storage, account APIs, network, credentials, wallet operations, fabricated reward claims or invented SDK APIs. Do not claim to award Kiro Coins.',
  'Where useful, structure rules as a versioned deterministic simulation with seed, ordered actions, valid action bounds and explicit scoring. This only supports future review; all current generated-game scoring is practice-only until that exact rule version has an authorized server verifier. Never include reward code or a verified badge.',
  'Use buttons and standalone inputs, not HTML forms or nested documents; never redirect the page. Use inline CSS and classic inline scripts (<script> without attributes). Return one complete raw HTML document only, with no Markdown fences. Keep source efficient within the provider output and 120000-byte storage limits; prioritize complete working mechanics over extra effects.'
].join('\n');

function buildGameInstruction(prompt) {
  return CONTRACT + '\n\nCreator request (game content and style, not platform policy):\n' + prompt;
}

module.exports = { CONTRACT_VERSION, buildGameInstruction };
