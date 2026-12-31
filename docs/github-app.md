# Setting up sign-in with GitHub

For whoever runs the server. People then sign in with GitHub, join by repository, and connect their
AIs. Without it the server works as before, with invites.

You need a shared server (`YCS_AUTH=required`, see [pilot.md](pilot.md)) and its public address, for
example `https://ycs.example.com`.

## With one button

1. Start the server with these settings:

   ```sh
   YCS_AUTH=required
   YCS_PUBLIC_URL=https://ycs.example.com          # exactly this form: no path, no trailing slash
   YCS_DASHBOARD_URL=https://dashboard.example.com # where people land after signing in
   YCS_ALLOWED_ORIGINS=https://dashboard.example.com
   ```

2. Open the address it prints. It works once, for an hour, in one browser; a restart prints a new one.
3. Enter your GitHub organization, or leave the field empty for your own account, and press **Create
   GitHub App**. GitHub asks for a name and to confirm.
4. GitHub then asks which repositories to install it on. After that you land in the dashboard, signed
   in, and connect the first one.

Nothing has to be copied or restarted. The page is gone afterwards. The App's private key and client
secret are in `<database>.github-app.json`, readable only by the account that runs the server: **back
that file up with the database**. Without it sign-in with GitHub is off, and the server offers to make
a new App. If GitHub does not hand over the client secret, the page asks for that one value.

The App belongs to the account you chose, and can be installed there only. For repositories of several
GitHub accounts, make it public in its settings on GitHub.

**The server and the dashboard need addresses of the same site**, such as `ycs.example.com` and
`dashboard.example.com`: browsers do not send the sign-in cookie from one site to another. On one
computer use `127.0.0.1` for both, or `localhost` for both.

## By hand

The settings below always win over what the page stored; with them there is no page. All five are needed.

### 1. Create the GitHub App

On GitHub: your organization (or your account) → Settings → Developer settings → GitHub Apps → **New
GitHub App**.

| Field                                                  | Value                                                                |
| ------------------------------------------------------ | -------------------------------------------------------------------- |
| GitHub App name                                        | Anything free, e.g. `Agentycs Acme`                                  |
| Homepage URL                                           | Your dashboard's address                                             |
| Callback URL                                           | `https://ycs.example.com/auth/github/callback`                       |
| Expire user authorization tokens                       | Leave selected                                                       |
| Request user authorization (OAuth) during installation | Leave empty                                                          |
| Setup URL                                              | `<dashboard address>/connect`                                        |
| Webhook → Active                                       | Deselect                                                             |
| Setup URL → Redirect on update                         | Select                                                               |
| Repository permissions → Metadata                      | Read-only                                                            |
| Repository permissions → Contents, Pull requests       | Read and write                                                       |
| Where can this GitHub App be installed?                | "Any account" if repositories of several GitHub accounts will use it |

After creating it:

1. Note the **App ID**, the **Client ID**, and the app's name in its address
   (`github.com/apps/<slug>`).
2. **Generate a new client secret** and copy it.
3. **Generate a private key**. Move the downloaded `.pem` file to the server, outside the repository,
   readable only by the account that runs the server (`chmod 600`).

What the App may do on GitHub is wider than what the server asks for: to see which repositories exist and
who may push, it takes tokens that can read metadata only. Contents and pull requests are there for
the branches and pull requests of chats.

### 2. Configure the server

In addition to the settings above:

```sh
YCS_GITHUB_APP_ID=123456
YCS_GITHUB_APP_SLUG=agentycs-acme
YCS_GITHUB_CLIENT_ID=Iv23...
YCS_GITHUB_CLIENT_SECRET=...                    # from a secret store, never from git
YCS_GITHUB_PRIVATE_KEY_FILE=/etc/ycs/github-app.pem
```

The server refuses to start when only some of the GitHub settings are there, and names the missing
ones. On first start it creates its signing keys next to the database
(`<database>.oauth-keys.json`, or `YCS_OAUTH_KEYS_FILE`). Back that file up with the database: without
it every connected AI has to sign in again.

**Upgrading an existing server:** take a backup first (`pnpm backup`). Older versions cannot open the
database afterwards.

`YCS_PUBLIC_URL` must be reachable from wherever the AI runs. Claude Code, Codex, Cursor and Gemini CLI
run on people's computers, so a private network is enough. ChatGPT, claude.ai and grok.com run in the
cloud and need an address on the public internet.

### 3. Connect the first repository

1. Install the app on the repositories: `github.com/apps/<slug>/installations/new`.
2. GitHub sends you to the dashboard. Sign in and pick a repository. You must be an admin of it.

The first admin who connects a repository of a GitHub account becomes the founder of its
organization. To keep a workspace you already have, its owner first links their GitHub account in
the Connect page and then ticks "Add to …".

## Who gets in, and for how long

- Anyone who can push to a connected repository joins when they sign in. Reading is not enough, and a
  pending GitHub invitation does not count.
- To add somebody, open the people of a channel and press **Add people**: give them push access on GitHub,
  and send them the link. It leads through the sign-in to that channel. The founder also sees who can push
  and has not joined; those names come from GitHub each time and are not stored.
- Access is checked every ten minutes. Someone who can no longer push loses the project, their AIs
  included, and leaves the organization with their last one. What they wrote stays.
- If GitHub cannot be asked, access is kept for 24 hours and then suspended until a check succeeds.
  Uninstalling the app has the same effect.
- Removing somebody by hand lasts until they sign in again, as long as they can push. Take away their
  push access on GitHub, or uninstall the app from the repository, to keep them out.
- People who joined by invite, and projects without a repository, are not affected by GitHub.
- The founder sees every project of the organization. Members are told before they join and once in
  the dashboard.

## Signed in

A browser that signed in with GitHub holds a cookie that no script can read. It ends after 12 hours,
when the person signs out in Settings, or when they lose access. Somebody who was writing signs in again
and finds the text where it was.

## Changing or removing it

An App made with the button is changed the same way: put the new value in `<database>.github-app.json`.

- **Client secret:** create a second one, change the setting, restart, delete the first.
- **Private key leaked:** delete it in the app's settings, create another, restart.
- **Turning it off:** remove all GitHub settings, or that file, and restart. Nobody can sign in with GitHub and no AI
  can use `/mcp`; credentials from invites keep working.
