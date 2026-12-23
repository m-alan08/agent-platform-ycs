# Setting up sign-in with GitHub

For whoever runs the server. People then sign in with GitHub, join by repository, and connect their
AIs. It takes about ten minutes. Without these steps the server works as before, with invites.

You need a shared server (`YCS_AUTH=required`, see [pilot.md](pilot.md)) and its public address, for
example `https://ycs.example.com`.

## 1. Create the GitHub App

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
| Repository permissions → Metadata                      | Read-only. Nothing else.                                             |
| Where can this GitHub App be installed?                | "Any account" if repositories of several GitHub accounts will use it |

After creating it:

1. Note the **App ID**, the **Client ID**, and the app's name in its address
   (`github.com/apps/<slug>`).
2. **Generate a new client secret** and copy it.
3. **Generate a private key**. Move the downloaded `.pem` file to the server, outside the repository,
   readable only by the account that runs the server (`chmod 600`).

The app cannot read code, issues or pull requests. It sees which repositories exist and who may push.

## 2. Configure the server

```sh
YCS_AUTH=required
YCS_PUBLIC_URL=https://ycs.example.com          # exactly this form: no path, no trailing slash
YCS_DASHBOARD_URL=https://dashboard.example.com # where people land after signing in
YCS_ALLOWED_ORIGINS=https://dashboard.example.com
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

## 3. Connect the first repository

1. Install the app on the repositories: `github.com/apps/<slug>/installations/new`.
2. Open the dashboard's **Connect** page and sign in.
3. Pick a repository. You must be an admin of it.

The first admin who connects a repository of a GitHub account becomes the founder of its
organization. To keep a workspace you already have, its owner first links their GitHub account in
the Connect page and then ticks "Put it in … instead of a new organization".

## Who gets in, and for how long

- Anyone who can push to a connected repository joins when they sign in. Reading is not enough, and a
  pending GitHub invitation does not count.
- Access is checked every ten minutes. Someone who can no longer push loses the project, their AIs
  included, and leaves the organization with their last one. What they wrote stays.
- If GitHub cannot be asked, access is kept for 24 hours and then suspended until a check succeeds.
  Uninstalling the app has the same effect.
- Removing somebody by hand lasts until they sign in again, as long as they can push. Take away their
  push access on GitHub, or uninstall the app from the repository, to keep them out.
- People who joined by invite, and projects without a repository, are not affected by GitHub.
- The founder sees every project of the organization. Members are told before they join and once in
  the dashboard.

## Changing or removing it

- **Client secret:** create a second one, change the setting, restart, delete the first.
- **Private key leaked:** delete it in the app's settings, create another, restart.
- **Turning it off:** remove all GitHub settings and restart. Nobody can sign in with GitHub and no AI
  can use `/mcp`; credentials from invites keep working.
