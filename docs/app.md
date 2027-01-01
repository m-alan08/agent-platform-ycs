# The Agentycs app

A Mac app (Apple silicon, macOS 13 or newer) in `apps/desktop`. Its window shows the pages of the team's server, so a
change to those reaches everybody at once. Behind the window it runs the person's own AIs. Only a change to that part
needs a new download.

## For the person

Download it from the front page of the server (or `<server>/download`), open it, sign in with GitHub, press Connect beside an AI. No command is needed.
The maker's own program is installed if it is missing, and the maker's own page takes the sign-in. The app asks once,
in a dialog of its own, whether that AI may answer here. Closing the window hides it: the AIs go on and notices still come. Quitting stops them.

**Dictation** (macOS 26 or newer): the microphone in every message box, also in channels, threads and where a message is changed, or ⌃M. macOS turns the speech into text on the Mac; no
sound is stored or sent. macOS asks for the microphone the first time.

**Limits**: a small ring beside the clock shows how much of their five hours the fullest of the person's AIs has used.
Its menu lists every AI with each limit of its plan ("Claude · 62% · resets 3:10 PM") and, where the server can tell,
when it is used up at the pace of now. A notice comes once when five hours pass 85%, and once when a limit that was
reached has reset. All of it is what the workers report to the server; no other app is read. File, "Limits in the menu
bar" turns the ring and these notices off, and then the server is not asked either.

**Notices** come when a chat is ready or needs an answer while the person looks at something else. They have the chat's
name and never its words. ⌘/ lists the keys.

## What is where

| Folder                                   | What                                                    |
| ---------------------------------------- | ------------------------------------------------------- |
| `~/Library/Application Support/Agentycs` | The window's session, `state/` with keys and agreements |
| `~/.local/share/agentycs`                | Copies of repositories, and what is being worked on     |
| `~/Library/Logs/Agentycs/agentycs.log`   | What the workers say (File, Show log)                   |

It shares nothing with `ycs start` on the same Mac but the sign-ins of the makers' programs.

## Linux and Windows

The same app is built for both (see Building). The Linux one was started here; nobody has used the Windows one yet.
What differs from a Mac, in `apps/desktop/src/system.ts` and `packages/client/src/runtime/platform.ts`:

- **No dictation**: the helper is Apple's. The microphone is not shown.
- **No "Update"**: the app does not look for a newer one. The server still says when it is too old.
- **Closing the window quits**, and the AIs stop with it.
- **Starts at login**: on Linux a file in `~/.config/autostart`; on Windows the system's own entry.
- **Locking in**: Linux needs `bubblewrap` and `socat`; Windows has no lock. Without one, Gemini and Grok do
  not answer and Claude runs no code for a chat; nothing runs unlocked instead. The app says so once, and in its log.
- **The sign-in link** `agentycs://` needs the app to be installed (the installer on Windows, a desktop entry on Linux).
  An AppImage that was only downloaded has none: the page offers to paste the code instead.
- **Windows**: the work is in `%LOCALAPPDATA%\agentycs`. A program that npm installed (`claude.cmd`) is started as what
  that file leads to, never through `cmd.exe`; another `.cmd` is refused. A program is ended with `taskkill /T /F`, and
  what a worker that was killed left running is not found again.

## What the pages may do

`window.agentycs` ([packages/protocol/src/desktop.ts](../packages/protocol/src/desktop.ts)) starts and ends sign-ins. It
names no program, file or address, and it cannot agree or install: the app's own dialogs ask. It can ask for the chats of an AI's own app to be shown, for
earlier ones, or for one to be opened there; the app confirms the first two, and offers only what it found itself. Only the top frame of the
server's address may call it. Everything outside that address opens in the browser.

## Building

```bash
AGENTYCS_SERVER=https://agentycs.example.com pnpm --filter @ycs/desktop package
```

makes `apps/desktop/release/Agentycs.dmg` and `Agentycs.zip` (the same app, for "Update") on a Mac, an AppImage and a
`.tar.gz` on Linux, an installer and a `.zip` on Windows: always for the kind of computer it is built on. `--dir` makes
only the folder. With `--linux` or `--for-tests` it is a
folder that tests may drive, which the app for people refuses. `pnpm test:e2e:app` uses the
packaged app like a person does (Linux: under `xvfb-run -a`; the dashboard built with `NEXT_PUBLIC_YCS_API_URL=/v1`).

## A new version

1. Raise `version` in `apps/desktop/package.json`, merge.
2. Push the tag `v<version>`. [release.yml](../.github/workflows/release.yml) builds, tests and makes a draft release.
   The app is for the server named there, or in the repository variable `AGENTYCS_SERVER`.
   With the secret `AGENTYCS_UPDATE_KEY` it also signs `Agentycs.zip`; without it the release has no such file.
   Then it adds the files for Linux and Windows to the draft. If one of those fails, the draft stays as it is.
3. A person opens the draft's file on a Mac, then publishes it. Apps offer it within a day. The Windows file has not
   been used by anybody yet: try it, or take it out of the draft.

If an older app cannot work with the server any more, raise `OLDEST_APP` in `packages/backend/src/app.ts`.

There is no Apple account yet, so macOS asks people to press "Open Anyway" once; the download page shows how.

## "Update"

`.github/workflows/updates.yml` tries it on GitHub's Macs after each release: every published app is opened, answered with
"Later", opened again and updated, and an app built from the code goes the way of the button.

The app loads `Agentycs.zip` and `Agentycs.zip.sig` of the new release into a hidden folder beside itself. It takes them
only when our key signed exactly this version and this file, Apple's `codesign` finds the app inside whole, and it is
Agentycs in the offered version. Then the app ends, and a small script changes the two with two renames and opens the new
one. The one before stays beside it as "Agentycs (previous)" until the new one has started; if that does not happen, the
script puts it back and the app says so. If the power goes in between, "Agentycs (previous)" opens and goes back to its
place. The code is `apps/desktop/src/replace.ts`.

A new version is asked about once. After "Later" it stays as a button at the bottom of the sidebar until it is taken
(`Offer` in `apps/desktop/src/update.ts`). The app looks at each start and every four
hours. Apps before 0.4.4 have no such button of their own: the page puts a link to the new file in its place.

Opened from the disk image, in a folder that may not be written, or as long as `apps/desktop/src/update-key.ts` has no key,
the app shows the download page instead. An app of 0.2.0 or older has no "Update": download once more by hand.

The key, made once on a Mac:

```bash
node -e "const k = crypto.generateKeyPairSync('ed25519');
fs.writeFileSync('update-key.pem', k.privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
console.log(k.publicKey.export({ type: 'spki', format: 'pem' }))"
gh secret set AGENTYCS_UPDATE_KEY < update-key.pem
```

What it prints goes into `update-key.ts`. Keep the file somewhere safe and never in the repository. Whoever has it can
give every app a new version. With a new key, people have to download the app by hand once.
