# Master Plan: Apple-level animations and finish

## State on 2026-12-28

Built: phases 1 to 5, except the icon, which the user picks. App 0.4.0 is not released, nothing is merged.

- Measured: 200 posts on the page of a channel with 500, no picture over 20 ms when one comes or is sent (N2, in the cloud container).
- N3 missed: 10 KB more JavaScript, compressed, instead of 6. No dependency was added.
- On the Mac the app's suite passes up to dictation. There the fresh test build waits, most likely for a person to allow the microphone. How the three buttons stand on the page has to be looked at by a person.

## Unverified

| Claim                                                                                                 | What would verify it                                  |
| ----------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| `hiddenInset` with our page behaves on macOS 27: dragging, full screen, position of the three buttons | Phase 5, on the Mac                                   |
| Durations of SwiftUI's `smooth` and `snappy`: Apple's pages give no numbers [S4] [S5]                 | Not needed: D2 sets our own                           |
| `::details-content` in Safari and Firefox                                                             | Not needed: without it a fold opens at once, as today |

## Objective

Agentycs moves the way Apple's own apps do: things come from where they were asked for, leave the same way, can be turned round halfway, and never make anybody wait. Type, spacing and the Mac window then match that level. For everybody who uses the dashboard or the Mac app, and for a call with an investor in mid to late January.

The user on 2026-12-28, after confirming: "our current design is decent but the animations are where we are lacking like the small stuff that makes it look like a slideshow is bad". So the look stays; hard cuts go first (M13), and phase 4 stays small.

Done when M1 to M13 work in the browser suites and on the Mac, all existing suites pass, and before/after videos were shown. **Tier M**: many screens, no new dependency, no data change.

## References

R1, "Apple level design and animations", then "the main thing I want you to get from apple is the animations": Apple's guidelines and talks, S1 to S8. The motion is phases 1 to 3; everything else comes after it.

What Apple says, and what follows here:

| Apple                                                                         | Here                                                  |
| ----------------------------------------------------------------------------- | ----------------------------------------------------- |
| Motion with a purpose, never for its own sake [S1]                            | Each of M1 to M12 answers an action or shows a change |
| "Aim for brevity and precision in feedback animations" [S1]                   | N1                                                    |
| "Generally avoid adding motion to UI interactions that occur frequently" [S1] | F2: today's motion on every page and row goes         |
| "Let people cancel motion" [S1]; "constant redirection and interruption" [S2] | F3                                                    |
| "A consistent offscreen path as it enters and leaves" [S2]                    | F4                                                    |
| A button reacts on touch down [S2]                                            | M1                                                    |
| Bounce 0 when unsure, little bounce for a physical feel, care above 0.4 [S3]  | D2                                                    |
| Glass never in the content layer, sparingly elsewhere [S6]                    | The user chose none at all: F9                        |
| macOS text: 13 pt body, 10 pt smallest, no light weights [S7]                 | F8                                                    |
| Do not hide the sidebar by default, two levels at most [S8]                   | Kept as it is                                         |

## Context

- All motion is CSS in `apps/dashboard/src/app/globals.css`: keyframes `rise`, `appear`, `pop`, `draw`, `shake`, `shimmer`, `slide-in`, `ease-out`, 0.12 to 0.35 s. What opens with a keyframe **has no way out** and cannot turn round.
- Too much moves on frequent actions: each page fades (`#main > *`), and each row of each list rises (`nav li`, `ul[aria-label] > li`).
- Nothing connects two places: a sent message, a thread, a menu and a preview simply appear.
- Other findings from screenshots of 2026-12-28: a zero from another font inside Inter ("$100"), times in a mono font, the browser's own arrows in some menus beside ours in others, a header line that stops short of the scrollbar, a plain title bar over the app, no "follow my computer" theme and a dark flash for people who chose light (`lib/theme.ts`, applied after the first drawing). The browser tab's icon is a grey tile with a "y" (`app/icon.svg`), the app's a black tile with an "a" (`apps/desktop/icons/icon.png`): two different marks.
- Rules: `docs/design.md`, `AGENTS.md`. No Co-authored-by or other AI attribution. Suites `ux-rules`, `app`, `channels` check motion by keyframe name; those checks change with it.
- Measured in Chromium 159 with one script: a transition turns round from where it is, `<dialog>` can fade out with `allow-discrete`, `::details-content` animates to `auto` height, `linear()` works.

## Requirements

### The animations

| ID  | What moves                                           | How                                                                                                                                         |
| --- | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| M1  | Every button, row and card on press                  | Smaller at once on press (no delay), springs back on release                                                                                |
| M2  | A message being sent (chat, channel, thread)         | Leaves the box as a bubble and lands in its place, as in Messages                                                                           |
| M3  | The first message of a new chat                      | The box glides from the middle to the bottom while the title fades                                                                          |
| M4  | Menus, choices, the @ list                           | Grow out of the button that opened them, shrink back into it                                                                                |
| M5  | A thread beside a channel                            | Slides in from the right while the channel makes room; closes the same way                                                                  |
| M6  | Folds: "4 updates", steps, thinking, settings        | Open in height with the arrow; what is below moves along                                                                                    |
| M7  | A new post or a new answer                           | What is there moves up to make room, then it comes in. Only when the reader is at the bottom                                                |
| M8  | Allow, Dismiss, "Answering...", the answer           | One card that changes its size and content in place, nothing jumps                                                                          |
| M9  | A file card or picture that opens                    | Grows from its card to the preview, returns to it on close                                                                                  |
| M10 | The phone's drawer and thread                        | Follow the finger, go on with its speed, open or close by where it was heading                                                              |
| M11 | Chats in the sidebar that move (new, pinned, newest) | Glide to the new place; a number pops once when it rises                                                                                    |
| M12 | Dictation bars, switches, tabs, checks               | Bars with a spring, the tab's line slides, the switch's knob stretches a little on press                                                    |
| M13 | Going to another chat, channel or page               | What was seen before is there at once, no empty page and no grey shapes. Sidebar, header and box stay; the mark in the sidebar glides along |

### Rules and finish

- **F1** One set of tokens: `--spring` (calm), `--spring-snap` (a little bounce) and their durations. No other curve or duration for movement in the dashboard.
- **F2** No entrance motion on what happens often: changing page or chat, rows of a list that loads, text being written, typing.
- **F3** Everything that opens and closes can be turned round halfway, from where it is. No click waits for a movement.
- **F4** What comes in goes out the same way.
- **F5** With "reduce motion": no movement, a fade of 0.12 s at most, and nothing lost.
- **F6** The sizes, curves and rules are written in `docs/design.md`.
- **F7** The theme can follow the computer, and nothing flashes when a page opens.
- **F8** Apple's font on Apple devices, Inter elsewhere. One scale of sizes (11, 13, 15, 17, 22, 26 px), numbers of equal width instead of a mono font, no zero from another font.
- **F9** No glass: solid surfaces, one hairline and one soft layered shadow for what floats, inner corners that fit the outer ones, one arrow for all choices.
- **F10** In the Mac app the red, yellow and green buttons stand in our sidebar, and the top of the window drags it.
- **F11** One mark for the app, the browser tab and the sidebar, chosen by the user from three.
- **N1** No movement longer than 0.55 s; a menu can be used at once.
- **N2** 60 frames a second: at most 1 frame in 20 over 20 ms while M2, M4, M5, M6 run in a channel of 500 posts. Only `transform`, `opacity` and `clip-path` move, except the height in M6.
- **N3** No new dependency; at most 6 KB more JavaScript, compressed.
- **N4** Text contrast stays at least 4.5 to 1 in both themes. Everything works by keyboard as before, and focus never waits for a movement.

## Edge Cases

Tests are browser suites (`tests/e2e`) unless named otherwise. `motion` is a new one, `motion.e2e.ts`, built like `ux-rules.e2e.ts`.

| ID  | For         | Case                                                                            | Expected                                                                   | Test                                                                    |
| --- | ----------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| E1  | F3 M4 M5 M6 | Closed while it opens, or clicked five times fast                               | Turns round from where it is; ends as the last click asked                 | motion: positions before and after the turn                             |
| E2  | F5 all      | Reduce motion on, or switched on while the page is open                         | No movement; same end state                                                | motion, `reducedMotion`; the existing "none for those who ask for less" |
| E3  | M2          | The server refuses or is offline                                                | The words return to the box as today, no bubble left                       | ux-rules "refused send"                                                 |
| E4  | M2 M7       | Two messages sent quickly, or the live event arrives before the server's answer | Each once, each in its place                                               | motion                                                                  |
| E5  | M2          | Very long message, files, or none visible place (scrolled up)                   | Bubble fades in without a flight above 60 % of the window's height         | motion                                                                  |
| E6  | M7          | Reader has scrolled up                                                          | Nothing moves; the button "new" as today                                   | channels                                                                |
| E7  | M7 M11      | 50 posts at once, coming back after sleep                                       | No movement above 3 at once                                                | motion                                                                  |
| E8  | M8          | Somebody else answers while the button is pressed                               | The card goes to the newest state                                          | channels                                                                |
| E9  | M9          | The card is gone or out of sight on close                                       | Fades out in place                                                         | motion                                                                  |
| E10 | M9          | A slow or broken file                                                           | The frame opens at once, the content or the error follows                  | previews                                                                |
| E11 | M10         | Finger lets go halfway, a slow drag, a second finger, sideways scroll in code   | Speed and place decide; second finger ignored; code scrolls                | motion, touch events                                                    |
| E12 | M5 M10      | The window changes from 1280 to 360 px while a thread is open or moving         | Right layout at once, no thread lost                                       | channels                                                                |
| E13 | F3 N4       | Keyboard: Escape during opening, Tab into a menu that opens                     | Closes; focus goes to the first item, then back to the button              | motion                                                                  |
| E14 | F2          | Page change, first load, 8 chats clicked in a second                            | No entrance movement                                                       | motion: `getAnimations`                                                 |
| E15 | F1 F3       | A browser without `linear()`, `@starting-style` or `::details-content`          | Plain curve, or opens at once; nothing stays invisible                     | motion: rules removed by the test                                       |
| E16 | all         | Background tab, or removed from the page while moving                           | No error, nothing stuck half visible                                       | motion                                                                  |
| E17 | M6          | A fold with 100 rows, a fold in a fold, find in page                            | N2 holds; found text opens the fold as today                               | motion, ux-rules                                                        |
| E18 | F7          | Dark or light chosen before                                                     | Stays. Nothing chosen: follows the computer, also when it changes          | ux-rules                                                                |
| E19 | F7          | A damaged value (without storage the pages do not work at all, as before)       | Follows the computer                                                       | ux-rules                                                                |
| E20 | F8          | Long names, German words, right-to-left names, 200 % zoom                       | Nothing cut or over each other at 360 and 1280 px                          | ux-rules, screenshots                                                   |
| E21 | F10         | Old app 0.3.1 with the new pages                                                | Normal title bar, no empty room at the top                                 | app: bridge without the mark                                            |
| E22 | F10         | New app with an old server, sign-in page, "No connection", `/download`          | 28 px free at the top that drags; no text under the three buttons          | app                                                                     |
| E23 | F10         | Full screen, or a window under 768 px wide                                      | Full screen: no room kept. Narrow: the 28 px strip                         | app, and by hand on the Mac                                             |
| E24 | F10         | Buttons and links in the area that drags                                        | Still click                                                                | app                                                                     |
| E25 | N2          | Slow computer (processor four times slower in the test)                         | End state right, no click lost; the frame limit holds only without slowing | motion                                                                  |
| E26 | F9          | "Increase contrast"                                                             | Stronger hairlines                                                         | motion                                                                  |

F6 and F11: none, a document and a drawing. N1 and N3 are measured, see Verification.

## Tech Stack

| Layer                     | Choice                                                                                            | Version        | For                    |
| ------------------------- | ------------------------------------------------------------------------------------------------- | -------------- | ---------------------- |
| Open and close            | CSS transitions with `linear()` springs, `@starting-style`, `allow-discrete`, `::details-content` | in the browser | M1 M4 M5 M6 M8 M12, F3 |
| From one place to another | A helper of about 100 lines on the browser's `Element.animate`                                    | in the browser | M2 M3 M7 M9 M11        |
| Under the finger          | Pointer events in the same helper                                                                 | in the browser | M10                    |
| Kept                      | Next 16.5.0, React 19.3.1, Tailwind 4.3.5, Electron 45.8.2 (`package.json` files)                 | as they are    | all                    |

**Stack Verdict: no animation library.**

1. _Fit_: transitions turn round by themselves (measured), run outside the page's own work, and `linear()` holds a real spring [S9].
2. _Rivals_: **Motion** (formerly Framer Motion) carries speed through a turn and does M9 for us, but is a new package on every page against N3, and its parts replace our own elements in 40 files. **React's `ViewTransition`**, in our React already [S10], draws pictures of the page while it moves, which goes against F3's "no click waits", and suits page changes, which F2 forbids. **GSAP** is made for scenes on a timeline, which we have none of.
3. _Cost_: a CSS spring loses its speed when it is turned round. At 0.35 s that is hard to see; under a finger (M10) the helper works out the curve from the finger's speed. **This is the close call.** If M9 or M10 does not feel right on the Mac after phase 3, Motion is taken for those two only, after asking.
4. _Existing_: today's keyframes fail F3 and F4. They stay for what only runs one way: spinner, shimmer, shake.

## Architecture

**D1 `apps/dashboard/src/lib/motion.ts`** (new): `spring(duration, bounce, speed?)` gives points for `linear()` and keyframes from Apple's formula, mass 1, stiffness (2π / duration)², damping 4π (1 − bounce) / duration [S3]; `glide(element, from)` moves an element from an old place to its new one; `less()` is "reduce motion". Any running movement of the element is read and stopped first, so that it goes on from there.

**D2 Tokens** in `globals.css`, made by `spring()` and compared by a test:

| Token           | Duration, bounce | At rest after | For                   |
| --------------- | ---------------- | ------------- | --------------------- |
| `--spring`      | 0.35 s, 0        | 0.51 s        | M3 M5 M6 M7 M8 M9 M11 |
| `--spring-snap` | 0.30 s, 0.15     | 0.42 s        | M1 M2 M4 M12          |
| `--fade`        | 0.12 s           | 0.12 s        | colour, reduce motion |

**D3 `components/pop.tsx`** (new): one part for all floating menus (composer, model menu, chat title, channel menu, @ list, `Menu` in `ui.tsx`), which today repeat the same classes. It stays in the page until it has closed, cannot be clicked while closing, and grows from the side of its button.

**D4 Mac window**: `titleBarStyle: 'hiddenInset'` and the theme's `backgroundColor` in `apps/desktop/src/main.ts`; `preload.ts` marks `<html data-window="inset">` and takes it away in full screen. The page gives the sidebar its room from that mark. A page that does not know it gets the 28 px strip from the app (`insertCSS`), which covers E22. No protocol change.

**D5 Theme**: a script of a few lines in the page's head sets the class before the first drawing; `ycs.theme` gets a third value, `auto`.

## Implementation Phases

Each phase: tests first, `pnpm check` and the affected suites, a review by one separate subagent that tries to break it, a before/after video, commit and push on `claude/modest-bohr-0t3ycz`.

1. **The spring and what opens** (F1 to F5, M1 M4 M6 M12). `motion.ts`, tokens, `pop.tsx`, `globals.css`, `ui.tsx`, menus, `steps.tsx`, `thinking.tsx`, `post.tsx`. Remove the motion F2 forbids. Done: E1 E2 E13 to E17 pass.
2. **Messages and threads** (M2 M3 M5 M7 M8 M11). `composer.tsx`, `messages.tsx`, `channels/{log,post,place,write,sidebar}.tsx`, `shell.tsx`. Done: E3 to E8 and E12 pass, N2 measured.
3. **Files and the phone** (M9 M10). `file-preview.tsx`, `file-view.tsx`, `shell.tsx`, `channels/place.tsx`. Done: E9 to E11 pass, and the close call is decided on the Mac.
4. **Type, surfaces, theme** (F6 to F9). `globals.css`, `layout.tsx`, `theme.ts`, `ui.tsx`, `docs/design.md`. Done: E18 to E20 and E26 pass; screenshots of every page at 360 and 1280 px, light and dark, looked at.
5. **Mac window and icon** (F10 F11). `main.ts`, `preload.ts`, `offline.html`, `icon.svg`, `icons/icon.png`. Three icons shown, one picked. Done: E21 to E24 pass, tried on the Mac from the test clone.
6. **All of it**: every suite, videos, the report. Then ask about merging, the server and app 0.4.0. The server first, then the app.

## Pitfalls

| Pitfall                                                                                       | Countermeasure                                                                     |
| --------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| `allow-discrete` inside the short `transition` makes older browsers drop the whole line [S11] | `transition-behavior` on a line of its own                                         |
| Firefox may not hold `display` on the way out [S11]                                           | It then closes at once; `pop.tsx` ends on a timer too, not only on `transitionend` |
| `transform` on a parent moves `fixed` children to another origin                              | Move the inner part, not the page; today's comment in `globals.css` says the same  |
| See-through windows broke clicks in Electron [S12]                                            | No glass, so no `vibrancy`                                                         |
| Moving 500 posts                                                                              | `glide` only touches what is in sight                                              |
| Apple's font may not be sent along with a page                                                | Only named (`-apple-system`), never shipped                                        |

## Verification

`corepack pnpm check`; dashboard build; the 14 suites plus `test:e2e:motion`, added to `package.json` and to CI beside the others. `tests/motion.test.ts` checks the spring's numbers (end value, highest point, tokens equal to the formula). N1: the longest running animation in `motion`. N2: frame times in `motion`. N3: size of the build before and after. N4: the contrast of all token pairs in `tests/motion.test.ts`. By hand on the Mac: M1 to M12, dragging, full screen.

## Risks

| Risk                                      | Likelihood | Impact | Mitigation                                                                         |
| ----------------------------------------- | ---------- | ------ | ---------------------------------------------------------------------------------- |
| Feels slower instead of better            | Medium     | High   | N1, F2, the user sees a video after phases 1 and 2                                 |
| Existing tests hit things while they move | High       | Low    | Playwright waits for a place to be still; end states are checked, not pauses added |
| New look late before the call             | Low        | High   | Phases 1 and 2 already carry most of it and stand alone                            |

## Out of Scope

New features, sounds, vibration, page-to-page movement, real logos of the AI makers (their brand rules need reading first), the phone app, a marketing page.

## Assumptions

- A1 Whoever never chose a theme now gets the computer's instead of dark.
- A2 The indigo accent and the near-monochrome look stay.
- A3 Entrance motion on pages and list rows is removed, because Apple advises against it on frequent actions.
- A4 The pending team view is on the same branch, so this builds on it, and one merge would bring both unless it is merged before.

## Sources

- S1 https://developer.apple.com/design/human-interface-guidelines/motion
- S2 https://developer.apple.com/videos/play/wwdc2018/803/ (partly read as a summary)
- S3 https://developer.apple.com/videos/play/wwdc2023/10158/
- S4 https://developer.apple.com/documentation/swiftui/animation/smooth
- S5 https://developer.apple.com/documentation/swiftui/animation/snappy
- S6 https://developer.apple.com/design/human-interface-guidelines/materials
- S7 https://developer.apple.com/design/human-interface-guidelines/typography
- S8 https://developer.apple.com/design/human-interface-guidelines/sidebars
- S9 https://developer.chrome.com/docs/css-ui/css-linear-easing-function
- S10 https://nextjs.org/docs/app/guides/view-transitions (search excerpt; `react@19.3.1` here exports it)
- S11 https://developer.chrome.com/docs/modern-web-guidance/guides/ui-behaviors/animate-element-entry-exit (search excerpt)
- S12 https://github.com/electron/electron/issues (search excerpt: clicks lost with `vibrancy`)
