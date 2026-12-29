# Master Plan: a front page to download Agentycs or use it in the browser

> **Changed on 2026-12-29, after the founder saw the first build** ("don't make it AI generative slop"). In force
> now, in place of F7, F8, E15 to E17, E19, A1 and the demo in Architecture and phase 3:
>
> - The page is one take led by the scroll bar (`components/landing/film.ts`, drawn with WebGL in `worlds.ts`).
>   It begins inside our icon: a black bubble with three dots. The dots are worlds apart, then speak in one
>   chat, then stand at the lines they change, then the view draws back to the whole bubble on white.
> - The movement comes from the scroll bar: the letters of a headline come and go one after the other, dots that go fast
>   are drawn out like drops, the lines of the file draw themselves, who speaks swells.
> - Sizes as on other product pages: the largest headline is 84 px on a laptop. Only transforms and opacity
>   follow the scrolling, through a spring without a bounce.
> - Headline: "Get your AIs talking." Font: Mona Sans (OFL), served by us; the one new package.
> - Nothing plays longer than 5 s without somebody moving [S6], so there is no Pause button.
> - "Reduce motion", no script, no WebGL, or letters too large for one window: the same words as a page to read.
> - It looks the same whatever the computer's theme is.
> - "They are warned before they change the same lines" stays the claim: the page does not say "never collide".

## Unverified

| ID  | Claim                                                                                                     | What verifies it                                         |
| --- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| U1  | Linear, Notion, Slack and Devin show the same pattern as Claude and Cursor. Their sites are blocked here. | Look at them in a browser. The plan does not rest on it. |
| U2  | `chatgpt.com/download` has one main button. The text we got had no label for it [S2].                     | Look at it in a browser.                                 |

## Objective

Somebody who hears of Agentycs opens its address, sees within seconds what it is, and either downloads the Mac
app or goes on in the browser. Today they see the name and "Continue with GitHub", nothing else.

**Done when** the main address shows the front page to anybody who is not signed in, its Download button
delivers the newest published app, and "Use in browser" leads through GitHub into the chats. **Tier M.**

## References

None supplied. Named: "other AI services".

| ID  | Page            | Taken from it                                                                                                                           |
| --- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| R1  | Claude [S1]     | "Download Claude", one line, one button "Download for macOS"; "Login" in the header; how the browser differs is only in the FAQ. F2, F3 |
| R2  | ChatGPT [S2]    | A very short page: a title and the ways to get it. F1                                                                                   |
| R3  | Cursor [S3][S4] | Main button "Download for macOS" beside quieter ones; the browser is a second choice ("Start Cursor in Web"). F2, F4                    |

All lead with one download button. None says clearly in its first screen that a browser will do: we do (F4).

## Context

- `/download` exists: name, "Download for Mac", three steps for the first start (`apps/dashboard/src/app/download/page.tsx`).
  It is public and outside the providers (`components/shell.tsx:647`). The app and the Connect page link to it
  (`apps/desktop/src/main.ts:42`, `components/app-ais.tsx:320`).
- Signed out, **every** address shows `SignIn` (`components/shell.tsx`, `SignedIn`). It also carries people who
  signed in with GitHub and are in no team yet (`components/sign-in.tsx`, `FirstStep`), and says who can read
  what (`foundersSee`). That warning stays before the sign-in (`docs/design.md`, rule 6).
- The Mac app shows the same pages; `theApp()` tells (`lib/desktop.ts`).
- The app is not checked by Apple (decision of 2026-12-24), so the first start needs "Open Anyway" [S5].
- The app needs Apple silicon and macOS 13 (`docs/app.md`). There is none for Windows, Linux or phones.
- AIs answer in the browser only while the app is open on their person's Mac; ChatGPT, Claude and the others are
  connected in the app (`components/app-ais.tsx`, `InBrowser`).
- Conventions: `docs/design.md`, `tests/look.test.ts`, springs from `lib/motion.ts`, no new packages.

**Decisions of 2026-12-29:** at the main address; a moving demo; a first screen plus three points; the Mac's part
said in one line. This departs from "one thing per screen" (`docs/design.md`) for this page only.

## Requirements

- **F1** One page, `Landing`, at `/download` for everybody and at `/` for whoever is signed out in a browser. (R2)
- **F2** First screen: name, headline, one line, two buttons, one note, the demo. On a Mac "Download for Mac" is
  the main button and "Use in browser" the second. (R1, R3)
- **F3** On everything else "Use in browser" is the main button, and "The app is for Mac" stands where the
  download was. The header has "Sign in", or "Open Agentycs" for who is signed in.
- **F4** Under the buttons: "Your AIs run on your Mac while Agentycs is open. Use them from any browser." and, on
  a Mac, "Needs an M1 or newer, and macOS 13."
- **F5** "Download for Mac" starts the newest published `Agentycs.dmg` and brings the three first steps into view.
- **F6** "Use in browser" and "Sign in" lead to `/sign-in`, which is today's `SignIn` with its warning.
- **F7** The demo is a small chat window that plays once, about 12 s: a person asks in a channel, a teammate's AI
  answers, a second AI says that it is changing the same file, and waits. Then "Play again". Made-up names,
  marked "Example".
- **F8** Three points, a title and one sentence each: "Bring your own AI" (Claude, ChatGPT, Gemini, Grok; each
  with its person's own account), "Ask a teammate's AI" (it answers when its person allows it), "No two AIs in
  each other's way" (they are warned before they change the same lines).
- **F9** Every other address, signed out, shows `SignIn` as today, and leads back to that address.
- **N1** No request to anybody but our own server when the page opens; no counting of visitors.
- **N2** The first screen fits 1280 × 720 without scrolling; nothing wider than the window at 360 px.
- **N3** WCAG 2.2 AA: what moves longer than 5 s can be paused [S6]; "Reduce motion" shows the end at once.
- **N4** `/download` is whole in the HTML the server sends. No layout shift when the demo begins.
- **N5** No maker's logo, no customer names, no numbers we cannot show.

## Edge Cases

Tests: **C** = `tests/e2e/connect.e2e.ts` (real server with sign-in and a stand-in GitHub), **A** =
`tests/e2e/app.e2e.ts`, **U** = `tests/e2e/ux-rules.e2e.ts`, **L** = new `apps/dashboard/test/landing.test.ts`.

| ID  | For    | Case                                                                                          | Expected                                                                                | Test                                      |
| --- | ------ | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------- |
| E1  | F1     | Signed out at `/`                                                                             | Front page                                                                              | C                                         |
| E2  | F1     | Signed in at `/`                                                                              | Chats; the front page never flashes                                                     | C watches the page from the first picture |
| E3  | F1, F9 | Signed in with GitHub, in no team, or just back from GitHub or from installing the GitHub app | The step that is missing (`FirstStep`), not the front page                              | C                                         |
| E4  | F1     | In the Mac app, signed out                                                                    | Plain `SignIn`                                                                          | A                                         |
| E5  | F1     | A server without sign-in (own computer)                                                       | Chats at `/`, as today; `/sign-in` leads to `/`                                         | `dashboard.e2e.mjs`                       |
| E6  | F9     | Signed out at `/chats/…` from a link                                                          | `SignIn`, then that chat                                                                | C                                         |
| E7  | F1     | The sign-in ends while somebody works                                                         | The notice as today, the page stays                                                     | C, exists                                 |
| E8  | F1     | The server does not answer                                                                    | `/`: as today. `/download`: whole, since it asks nothing                                | C stops the server                        |
| E9  | F6     | Signed in at `/sign-in`                                                                       | Goes to `/`                                                                             | C                                         |
| E10 | F6     | The server offers no GitHub sign-in                                                           | `/` as today, no front page with a button that leads nowhere                            | L                                         |
| E11 | F2, F3 | Mac, iPad (says it is a Mac), iPhone, Windows, unknown                                        | Main button as F2 and F3; until the script runs, the Mac's                              | L with their user agents                  |
| E12 | F3     | Intel Mac: the browser cannot tell                                                            | The note says what is needed                                                            | C reads the note                          |
| E13 | F5     | Pressed twice; GitHub is down                                                                 | The browser's own download and error; our page stays                                    | C: address and `href` only                |
| E14 | F5     | The first start is refused by macOS                                                           | The three steps, "Done" and "Open Anyway" as Apple names them [S5]                      | C                                         |
| E15 | F7, N3 | "Reduce motion", no script                                                                    | The end of the demo stands there                                                        | U                                         |
| E16 | F7, N3 | Pressed pause; another tab; scrolled away                                                     | It stops, and goes on from there                                                        | U                                         |
| E17 | F7     | Screen reader, keyboard                                                                       | One sentence says what the demo shows; nothing in it takes the focus; Pause is a button | U                                         |
| E18 | F2, N2 | 360, 768, 1280 px; phone on its side; text at 200 %                                           | Nothing cut, the buttons above the fold at 360 × 740                                    | U                                         |
| E19 | F2     | Dark and light                                                                                | Follows the computer                                                                    | U takes both                              |
| E20 | F1     | Old links to `/download` from the app and from Connect                                        | Same address, more on it                                                                | A, C                                      |
| E21 | F8, F4 | Too many words creep in                                                                       | F4 and F8 at most as long as here                                                       | none: review                              |

Input, quota and data classes do not apply: the page takes no input and stores nothing.

## Tech Stack

| Layer    | Choice                                                        | Version                                | For    |
| -------- | ------------------------------------------------------------- | -------------------------------------- | ------ |
| Pages    | the dashboard, as it is (`apps/dashboard/package.json:20-35`) | Next.js 16.5, React 19.3, Tailwind 4.3 | all    |
| Movement | `lib/motion.ts`, as it is                                     | ours                                   | F7, N3 |
| Files    | GitHub Releases, as it is (`download/page.tsx:6`)             | `latest/download`                      | F5     |

### Stack Verdict

**In the dashboard, not a site of its own** (Webflow, a second Next.js on Vercel). Fit: F1 needs one address for
strangers and members, and F7 needs our real look. Rivals: a site apart needs a domain, a second deployment and a
copy of our look, and could not know who is signed in (E2, E9). Cost: the page changes only when the server is
updated, and is down when it is. Acceptable: without the server there is nothing to sign in to.

**A demo of our own parts, not a video.** Fit: N1, N2 and dark mode (E19) for a few kB. A film needs two
versions, weighs megabytes and is out of date with the next change. Cost: about 150 lines to keep.

## Architecture

```
/download ── outside the providers ──────────────► Landing        (whole from the server, asks nothing)
/         ── SignedIn: signed out? ── no ────────► chats
                       │ yes
                       ├─ app, came back, or has a GitHub sign-in ► SignIn / FirstStep
                       └─ otherwise ─────────────► Landing
/sign-in  ── signed out ► SignIn    signed in ► /
/anything ── signed out ► SignIn, then back there
```

- `lib/front.ts`: `showsFront({ path, app, arrived, github, signInUrl })`, a pure function, and `deviceOf(userAgent, touch)`.
- `components/landing/landing.tsx`: the page. `components/landing/demo.tsx`: a fixed list of scenes with their
  times; the state is the number of scenes shown. Fixed height. `role="img"` with one sentence, its content `inert`.
- `/download` cannot know who is signed in without asking (N1, E8): its header link always leads to `/sign-in`,
  which sends members on. "Open Agentycs" (F3) appears only if this browser has remembered chats (`lib/recents.ts`).
- Protocol and server: unchanged.

## Implementation Phases

1. **The ways in.** `lib/front.ts`, `app/sign-in/page.tsx`, `components/shell.tsx`; tests L, C, A (E1 to E11, E20).
   Done: every way in ends where the table says.
2. **The page.** `components/landing/landing.tsx`, `app/download/page.tsx`, texts, steps, three points; description
   in `app/layout.tsx`. Done: E12 to E14, E18, E19 pass; screenshots at 360 and 1280, light and dark.
3. **The demo.** `components/landing/demo.tsx`; one sentence in `docs/design.md` on why it may move here.
   Done: E15 to E17 pass.
4. **Also:** `tests/e2e/channels.e2e.ts`, "a change that was begun is there again": wait until the box is gone before the reload.
5. **All checks**, screenshots to the founder, then ask: merge, and update the server. Done: the live address shows it.

## Pitfalls

| Pitfall                                                                                                      | Countermeasure                                  |
| ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------- |
| `metadata` does not work in a client page [S7]                                                               | Keep it in `layout.tsx`, as `/download` does    |
| Tests press "Continue with GitHub" at `/` (`connect.e2e.ts`, `objective.e2e.ts`)                             | They go through "Use in browser", as people do  |
| "Open Anyway" is offered only for about an hour after the first try [S5]                                     | The steps begin with opening the app            |
| Updating the server also brings pull request 66, whose change to the database cannot be undone by going back | Its copy from before; asked as its own question |
| Mentioning Claude or ChatGPT can look like a partnership                                                     | Names as plain words, no logos (N5)             |

## Verification

`pnpm check`, all `test:e2e*` suites, the app's suite on the founder's Mac. N1: C lists the page's requests. N2: U
measures. N4: `curl /download` contains the headline. N5: read. After the update: the live page in a browser, the
file's checksum against the release, and one sign-in by a person.

## Risks

| Risk                                      | Likelihood | Impact         | Mitigation                                     |
| ----------------------------------------- | ---------- | -------------- | ---------------------------------------------- |
| People expect AIs to answer without a Mac | medium     | they leave     | F4 says it before they begin                   |
| "Open Anyway" scares people off           | high       | fewer installs | the steps; Apple's check later, if you want it |
| A stranger signs in but has no repository | medium     | dead end       | `FirstStep` tells the next step, as today      |

## Out of Scope

An own domain, prices, a waiting list, Windows and phone apps, Apple's check, search engine work, translations,
privacy and terms pages.

## Assumptions

- **A1** Headline: "Your team's AIs, working together." Line: "Everyone brings their own. They share what they know."
- **A2** English only.
- **A3** The address stays agentycs-production.up.railway.app until you have a domain.
- **A4** No privacy or terms page yet. You will want both before showing it widely.

## Sources

- S1 https://claude.com/download
- S2 https://chatgpt.com/download
- S3 https://cursor.com/
- S4 https://cursor.com/download
- S5 https://support.apple.com/en-us/102445 and https://support.apple.com/en-euro/guide/mac-help/mh40616/mac
- S6 https://www.w3.org/WAI/WCAG21/Understanding/pause-stop-hide.html
- S7 https://nextjs.org/docs/app/getting-started/metadata-and-og-images
