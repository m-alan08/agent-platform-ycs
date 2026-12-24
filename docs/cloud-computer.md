# Cloud computers

Each person gets one small private computer on the server's machine. Their own, unmodified Claude Code
runs there under their own login, so nobody has to keep `ycs start` running. A server that is not set
up for this works as before. ChatGPT stays on people's own computers: OpenAI does not permit Codex in
hosted services, so the image has none and a test keeps it out.

## Set it up

The server's machine needs Docker Engine. The server calls the `docker` command, so its user must be
allowed to use it. That right is as good as root on that machine: run nothing else under that user.

```bash
docker build -f deploy/computer/Dockerfile -t agentycs-computer .
```

| Setting              | Meaning                                                                                                                                                    |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `YCS_COMPUTER_IMAGE` | Name of the image, for example `agentycs-computer`. Unset: no computers, and `docker` is never called. Needs `YCS_AUTH=required` and `YCS_MANAGED_RUNS=on` |
| `YCS_CLOUD_SIGN_IN`  | `on`: everybody may sign in to Claude there. `off` (default): only the server's founder, for themselves                                                    |

Leave `YCS_CLOUD_SIGN_IN` off until Anthropic has agreed in writing
([provider-compliance.md](provider-compliance.md)). The founder is the longest-standing owner of the
server's first organization.

Build the image again after each update. Computers use it from the next time they wake.

## How it behaves

- It sleeps after 5 minutes without work: the container is gone, the disk stays. It wakes when its
  person opens a chat or something is queued. The chat says "Starting", and after 60 seconds "Your
  computer did not start" with "Try again".
- A person can remove it on the Connect page. Chats with changes that are not on GitHub are named first.
  Leaving the organization removes it. The founder sees that it exists and what it does, not its login.
- One per person and organization.

## What keeps computers apart

- Own container, volume and system user. No capabilities, `no-new-privileges`, a read-only system, at
  most 2 GB of memory, one processor and 512 processes. Never `--privileged`, never Docker's socket.
- No network. Two sockets lead out: one to this server's API, and one that opens connections to public
  addresses on port 443 only. Private addresses, the machine itself and its metadata address are refused.
- A one-time code, valid for 10 minutes and only from that computer, is exchanged for the credential of
  that person's AI. No secret of the server or of anybody else gets in.
- The code a person pastes passes through this server to `claude auth login` and is neither stored nor
  logged. The login stays on the computer's disk.

## Code

An AI runs code only where bubblewrap can lock it in, as on people's own computers. That needs five more
system calls than Docker allows (`clone`, `mount`, `pivot_root`, `umount2`, `unshare`; see
`deploy/computer/seccomp.json`) and an unmasked `/proc`. The server tries this in a container first. Where
it does not work, containers keep Docker's own limits and code stays off.

## Limits

- Computers share the machine's kernel. This is for a team that trusts each other, not for strangers.
- Volumes have no size limit. Watch the disk.
- With AppArmor, as on Ubuntu, code probably stays off. This is not tested.
- Only repositories connected on GitHub work there. They are cloned whole on first use, without submodules,
  and files that Git LFS keeps stay pointers.
- The image was built and the real program's sign-in address read on 2026-12-24 (arm64). A sign-in to the
  end has only been tested with a stand-in, never with a real account.
- The server itself has to run on Linux: Docker Desktop on a Mac does not pass its sockets into containers.

## Tests

`tests/computers.test.ts` uses stand-ins for `docker` and `claude`. `tests/computers-docker.test.ts` uses
real containers and is skipped where the image is missing. `pnpm test:e2e:computer` covers the screens.
