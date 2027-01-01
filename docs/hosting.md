# Hosting a team's server

Since 1.18.0 the server and its pages can run as one service at one address. The Agentycs app opens that
address, and so can any browser. It keeps the team's chats; the AIs run on people's own computers.

`deploy/server/Dockerfile` builds it, `deploy/server/start.mjs` runs it. It needs a folder that stays, at
`/data`, and an address with https.

| Setting      | Default                                          | For                                                                                                                                |
| ------------ | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL` | On Railway the service's own, else this computer | The address people open, without a slash at the end. Search engines are told it too, so it is also needed while the image is built |
| `PORT`       | `8080`                                           | Where the service listens                                                                                                          |
| `DATA_DIR`   | `/data`                                          | Database, secrets, copies                                                                                                          |
| `TRUST_EDGE` | `1` on Railway, else off                         | The host's own proxy says who asks                                                                                                 |

Every `YCS_*` setting works too, except host, port and database. `deploy/server` sets sign-in as required and
managed runs on.

## On Railway

1. A new project from this repository. `railway.json` names the Dockerfile. Where Railway does not read that file
   any more, set the Dockerfile's path and the health check `/v1/health` in the service's settings.
2. A volume at `/data`, and **one** replica: SQLite has one server. A second copy waits for a minute and gives up.
3. Create the public address, then deploy again so that the service knows it.
4. Open the address `…/setup?…` from the log within an hour and create the GitHub App
   ([github-app.md](github-app.md)).

A merge to `main` goes live by itself only while Railway's own GitHub App is installed on this repository and the
service's source names the branch `main`. Without the App the service keeps its last deployment and says
nothing: on 31 December 2026 four merges waited until someone deployed them by hand. To check, look for a
deployment of the merge's commit a minute after it.

A new version means a few seconds without the server. Workers keep their answers and hand them in afterwards.

## Notifications on a phone

The pages can be added to a phone's home screen, and tell of what lands in "Needs you" while they are closed. For
that the server needs a key pair of its own. Make it once and add the three lines it prints to the service's
variables, with an address a push service may write to about this server:

```sh
node scripts/push-keys.mjs
```

```
YCS_PUSH_PUBLIC_KEY=…
YCS_PUSH_PRIVATE_KEY=…          # a secret, like the GitHub App's
YCS_PUSH_SUBJECT=mailto:you@example.com
```

Without them nothing is sent and the switch in Settings is not shown. A new pair ends what people turned on:
they turn it on again. The server then writes to the push services of the makers of browsers (Google, Mozilla,
Apple, Microsoft) and to no other address. A message is encrypted for the one browser it goes to.

On an iPhone or iPad, notifications work only after the page was added to the Home Screen (Share, "Add to Home
Screen") and opened from there. The person signs in once more in that app.

## A project's Slack channel

An owner pastes the address of a Slack "Incoming Webhook" under Projects, "Slack". The server keeps it and never
shows it again; to change it, disconnect and connect. It posts the line of the day, and, when the owner switches
it on, "<Name> has something waiting in Agentycs". Never a chat's title or text: Slack is outside of who may read
what. Nothing can be answered from Slack.

## Copies

Every night a copy of the database goes to `/data/backups`, and the last seven stay. They lie on the same disk:
let them go to a bucket too (below). Keep `ycs.sqlite.github-app.json` and `ycs.sqlite.oauth-keys.json` somewhere
else yourself: without those two everybody has to connect again, and they never go to the bucket. Back up the
volume at the host as well.

Just before an update changes the tables, the server also keeps `<YCS_DB>.before-<n>` beside the database, for a week.

To go back to one: stop the service, then `pnpm --filter @ycs/backend backup restore <file>` with `YCS_DB` set.

### In a bucket

With these set, each nightly copy also goes to a bucket (S3), packed, and the last 30 stay there. Without them
nothing changes. One bucket for one server.

| Setting                    | Default | For                                                            |
| -------------------------- | ------- | -------------------------------------------------------------- |
| `BUCKET_ENDPOINT`          |         | Its address, with https                                        |
| `BUCKET_NAME`              |         | Its name                                                       |
| `BUCKET_ACCESS_KEY_ID`     |         | The key's name                                                 |
| `BUCKET_SECRET_ACCESS_KEY` |         | The key. It must be able to read, write, list and delete       |
| `BUCKET_REGION`            | `auto`  | Its region, where the maker wants one                          |
| `BUCKET_PATH_STYLE`        | off     | `1`: the name goes in the path and not in front of the address |

The log says `copy in the bucket`, or in one line why not; then it is tried again every ten minutes. The oldest is
deleted only after the new one arrived whole. Packing needs free space beside the copy for a moment, and one packed
copy may have at most 5 GB.

To get one back, where these settings are:

```bash
node deploy/server/bucket.mjs list
node deploy/server/bucket.mjs get <name> /data/back.sqlite
```

The second unpacks it into a new file and checks it. Then go back to it as above.

A chat that somebody deleted is still in older copies. The server itself erases the last trace after 30 days, and
the copies in the bucket are gone 30 nights after that.
