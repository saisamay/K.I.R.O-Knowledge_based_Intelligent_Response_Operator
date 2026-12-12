# Shared launch: first staging increment

Inspiration: Meta's [video delivery overview](https://engineering.fb.com/2024/12/10/video-engineering/inside-facebooks-video-delivery-system/) describes prefetching video feed data independently of the visible surface. Kiro uses a smaller, bounded version of that idea; it does not download the whole catalog or start games as the user scrolls.

## Launch audit

| Entry | Previous route | Route with this change |
| --- | --- | --- |
| Home, vertical feed, Discover, Saved, profile | `launch(game)` with separate bundled/creator preparation | Same entry function; canonical games are checked before Start. Home and vertical feed may warm one visible title after it settles. |
| Chat and external shares | Catalog lookup before opening the player, plus a second lookup in the player | Open the player promptly, resolve the game by ID in the launch flow, and return to the existing screen. External links fall back to Home. |
| Kiro Originals | Packaged source; separate Android practice and verified sandbox runtime | Same instruction loading layout; the packaged download starts before Start, isolation remains unchanged. |
| Published MOG | Source looked up after Start, or before opening the preview from Studio | Canonical launch from Studio and Community. Load the approved version under the instructions. |
| Private MOG draft | Download before entering isolated preview | Load under the shared instructions, with no public cache or rewards. |
| Retry and wallet | Several paths; old offline arcade via its standalone page | Share entry/error retry for normal catalog Play; the legacy offline arcade and legacy challenge-specific screens retain their behavior in this increment. |

Publication is rechecked at each Play. The source cache keys on the game, active version, and publication ID, is limited to six in-memory entries, and is cleared on account reset. Data Saver and very slow connections skip background warmup; deliberate Play still works. No untrusted code runs or receives app credentials before Start. Verified game starts and finishes still use the existing server replay and coin ledger. No score field from HTML is an authority for coin payouts.

## Acceptance remaining

This increment does not unify the native isolated gameplay controls or all result layouts. Browser and handset tests are separate: confirm full-screen play, results and retry for all catalog titles and future creator games on Samsung before calling the shared player complete. A legacy game without a verifiable result may show only an in-game score; do not infer a verified score from the close event. Measure launch on the actual handset with cold and warm caches before making any speed claim.

## Staging verification

On a physical Samsung with build `3071e4c`, all 19 visible titles reached gameplay and responded to input. The 15 bundled games had a 0.817 s median from Play to playable (excluding the wait before pressing Start), in one pass. Both legacy creator titles reused their source on a second Play with zero new source requests; the catalog rechecked publication both times. This was a launch and first-input pass, not a full reward completion for every title.

The follow-up layout patch checks that Chess, Hidden Objects, 2048 and Word Connect fill the stage width with undistorted fields. The packaged browser suite passed at 390×844, 320×568 and 840×390. Tight viewports allow vertical scrolling where needed to keep controls reachable.

### Playfield sizing

Full-screen means that the board or playfield, not merely the artwork behind it, uses the available space without stretching or obscuring controls. A Samsung WebView reported a landscape media query with a portrait stage. The shared console now measures the stage and the four affected titles use those dimensions instead. In a live device style preview, Chess grew from about 185 to 410 CSS pixels in a 411-pixel stage. Chess, 2048, Hidden Objects and Word Connect accepted an input with the larger layouts. Classroom-small viewports may still need to scroll secondary controls; the board keeps its aspect ratio. The automated layout check now tests the playfield width as well as the artwork.

The measured-stage layout now covers all 15 bundled titles. Use portrait and compact landscape viewport tests to verify the playable surface, the controls, and that a tap still changes game state. The built-in MOG runner uses a measured full-view stage, preserves its logical coordinates when the device rotates, and keeps sandbox and score behavior unchanged. Live providers receive the same layout instructions for other genres; generated outputs still require preview validation before publication.
