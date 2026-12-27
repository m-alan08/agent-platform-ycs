# Hosting a team's server

Since 1.18.0 the server and its pages can run as one service at one address. The Agentycs app opens that
address, and so can any browser. It keeps the team's chats; the AIs run on people's own computers.

`deploy/server/Dockerfile` builds it, `deploy/server/start.mjs` runs it. It needs a folder that stays, at
`/data`, and an address with https.

| Setting      | Default                                          | For                                                 |
| ------------ | ------------------------------------------------ | --------------------------------------------------- |
| `PUBLIC_URL` | On Railway the service's own, else this computer | The address people open, without a slash at the end |
| `PORT`       | `8080`                                           | Where the service listens                           |
| `DATA_DIR`   | `/data`                                          | Database, secrets, copies                           |
| `TRUST_EDGE` | `1` on Railway, else off                         | The host's own proxy says who asks                  |

Every `YCS_*` setting works too, except host, port and database. `deploy/server` sets sign-in as required and
managed runs on.

## On Railway

1. A new project from this repository. `railway.json` names the Dockerfile. Where Railway does not read that file
   any more, set the Dockerfile's path and the health check `/v1/health` in the service's settings.
2. A volume at `/data`, and **one** replica: SQLite has one server. A second copy waits for a minute and gives up.
3. Create the public address, then deploy again so that the service knows it.
4. Open the address `…/setup?…` from the log within an hour and create the GitHub App
   ([github-app.md](github-app.md)).

A new version means a few seconds without the server. Workers keep their answers and hand them in afterwards.

## Copies

Every night a copy of the database goes to `/data/backups`, and the last seven stay. They lie on the same disk, so
copy them elsewhere now and then, together with `ycs.sqlite.github-app.json` and `ycs.sqlite.oauth-keys.json`:
without those two everybody has to connect again. Back up the volume at the host as well.

To go back to one: stop the service, then `pnpm --filter @ycs/backend backup restore <file>` with `YCS_DB` set.
