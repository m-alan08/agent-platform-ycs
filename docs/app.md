# The Agentycs app

A Mac app (Apple silicon, macOS 13 or newer) in `apps/desktop`. Its window shows the pages of the team's server, so a
change to those reaches everybody at once. Behind the window it runs the person's own AIs. Only a change to that part
needs a new download.

## For the person

**Not published yet:** 0.2.0 is a draft release, so the download button leads nowhere until a person publishes it.

Download it from `<server>/download`, open it, sign in with GitHub, press Connect beside an AI. No command is needed.
The maker's own program is installed if it is missing, and the maker's own page takes the sign-in. The app asks once,
in a dialog of its own, whether that AI may answer here. Closing the window keeps the AIs running, quitting stops them.

**Dictation** (macOS 26 or newer): the microphone in the message box, or ⌃M. macOS turns the speech into text on the Mac; no
sound is stored or sent. macOS asks for the microphone the first time.

**Notices** come when a chat is ready or needs an answer while the person looks at something else. They have the chat's
name and never its words. ⌘/ lists the keys.

Closing the window hides it, so that notices still come. Quitting ends everything.

## What is where

| Folder                                   | What                                                    |
| ---------------------------------------- | ------------------------------------------------------- |
| `~/Library/Application Support/Agentycs` | The window's session, `state/` with keys and agreements |
| `~/.local/share/agentycs`                | Copies of repositories, and what is being worked on     |
| `~/Library/Logs/Agentycs/agentycs.log`   | What the workers say (File, Show log)                   |

It shares nothing with `ycs start` on the same Mac but the sign-ins of the makers' programs.

## What the pages may do

`window.agentycs` ([packages/protocol/src/desktop.ts](../packages/protocol/src/desktop.ts)) starts and ends sign-ins. It
names no program, file or address, and it cannot agree or install: the app's own dialogs ask. It can ask for the chats of an AI's own app to be shown, for
earlier ones, or for one to be opened there; the app confirms the first two, and offers only what it found itself. Only the top frame of the
server's address may call it. Everything outside that address opens in the browser.

## Building

```bash
AGENTYCS_SERVER=https://agentycs.example.com pnpm --filter @ycs/desktop package
```

makes `apps/desktop/release/Agentycs.dmg` on a Mac; with `--linux` or `--for-tests` a
folder that tests may drive, which the app for people refuses. `pnpm test:e2e:app` uses the
packaged app like a person does (Linux: under `xvfb-run -a`; the dashboard built with `NEXT_PUBLIC_YCS_API_URL=/v1`).

## A new version

1. Raise `version` in `apps/desktop/package.json`, merge.
2. Push the tag `v<version>`. [release.yml](../.github/workflows/release.yml) builds, tests and makes a draft release.
   The app is for the server named there, or in the repository variable `AGENTYCS_SERVER`.
3. A person opens the draft's file on a Mac, then publishes it. Apps offer it within a day.

If an older app cannot work with the server any more, raise `OLDEST_APP` in `packages/backend/src/app.ts`.

There is no Apple account yet, so macOS asks people to press "Open Anyway" once; the download page shows how.
