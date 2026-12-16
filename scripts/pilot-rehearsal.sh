#!/usr/bin/env bash
# Local rehearsal of the messaging-only founder pilot (docs/pilot-messaging-only.md and the
# integrations runbook docs/adam-private-pilot.md), loopback only, on one build.
#
#   bash scripts/pilot-rehearsal.sh [<build-ref>] [--keep]     (default: HEAD)
#
# Three disposable worktrees of the build: host (backend and admin), owner laptop, Adam laptop.
# Each laptop has its own HOME and credentials file. Loopback servers are trusted implicitly, so
# no trust file is written. No secret is printed. Only the backend started here is stopped.
# Not rehearsed: TLS, the private network, the proxy, a second machine.
set -u
BUILD=${1:-HEAD}; KEEP=${2:-}
REPO=$(git rev-parse --show-toplevel)
SHA=$(git -C "$REPO" rev-parse --verify "$BUILD^{commit}") || exit 2
R=$(mktemp -d "${TMPDIR:-/tmp}/ycs-pilot-rehearsal-XXXXXX")
cleanup() {
  [ -n "${BACKEND_PID:-}" ] && kill "$BACKEND_PID" 2>/dev/null
  for w in host owner adam; do git -C "$REPO" worktree remove --force "$R/$w" >/dev/null 2>&1; done
  [ "$KEEP" = --keep ] && echo "kept $R" || rm -rf "$R"
}
trap cleanup EXIT
for w in host owner adam; do
  git -C "$REPO" worktree add -q --detach "$R/$w" "$SHA" || exit 2
  (cd "$R/$w" && corepack pnpm install --frozen-lockfile --offline --ignore-scripts >/dev/null 2>&1) || { echo "install failed in $w (offline store?)"; exit 2; }
done
HOSTDIR=$R/host
EXPECT_PROTOCOL=$(sed -n "s/.*PROTOCOL_VERSION = '\([0-9.]*\)'.*/\1/p" "$HOSTDIR/packages/protocol/src/version.ts")
DATA=$R/data
mkdir -p -m 700 "$DATA" "$R/home-owner" "$R/home-adam"
fmode() { stat -f %Lp "$1" 2>/dev/null || stat -c %a "$1"; }
private() { [ $(( 8#$(fmode "$1") & 8#077 )) -eq 0 ] && echo private || fmode "$1"; }
lsof -tiTCP:4399 -sTCP:LISTEN >/dev/null 2>&1 && { echo "port 4399 is in use; stop that first"; exit 2; }
PORT=4399
SERVER="http://127.0.0.1:$PORT/v1"
PROJECT=founder-trial
REF=trial-001
PASS=0; FAIL=0
ok() { echo "PASS  $1"; PASS=$((PASS+1)); }
no() { echo "FAIL  $1${2:+  ($2)}"; FAIL=$((FAIL+1)); }
check() { if [ "$2" = "$3" ]; then ok "$1"; else no "$1" "expected $3, got $2"; fi; }
hostenv=(YCS_HOST=127.0.0.1 YCS_PORT=$PORT YCS_AUTH=required YCS_MANAGED_RUNS=off YCS_TRUST_PROXY=0 YCS_DB=$DATA/pilot.sqlite)
ycs_owner() { (cd "$R/owner" && env HOME="$R/home-owner" YCS_CREDENTIALS_FILE="$R/home-owner/credentials.json" node packages/client/bin/ycs.mjs "$@"); }
ycs_adam()  { (cd "$R/adam"  && env HOME="$R/home-adam"  YCS_CREDENTIALS_FILE="$R/home-adam/credentials.json"  node packages/client/bin/ycs.mjs "$@"); }
code() { curl -sS --max-time 10 -o /dev/null -w '%{http_code}' "$@"; }
js() { node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{try{const v=JSON.parse(s);console.log(($1)(v)??'')}catch(e){console.log('PARSE_ERROR')}})"; }

echo "== host: owner initialization (build ${SHA:0:12}, protocol $EXPECT_PROTOCOL)"
OWNER_TOKEN=$(cd "$HOSTDIR" && env "${hostenv[@]}" corepack pnpm -s --filter @ycs/backend admin init --workspace founders --name "Founders" --owner alan --owner-name Alan 2>/dev/null | awk '/Owner credential/{getline; getline; print $1}')
[ -n "$OWNER_TOKEN" ] && ok "admin init issued an owner credential (not printed)" || no "admin init issued an owner credential"
check "database file is private" "$(private "$DATA/pilot.sqlite")" private

echo "== host: start backend"
(cd "$HOSTDIR" && env "${hostenv[@]}" corepack pnpm -s --filter @ycs/backend start >"$R/backend.log" 2>&1) &
for i in $(seq 1 40); do curl -fsS --max-time 1 "$SERVER/health" >/dev/null 2>&1 && break; sleep 0.5; done
BACKEND_PID=$(lsof -tiTCP:$PORT -sTCP:LISTEN | head -1)

echo "== preflight"
H=$(curl -fsS --max-time 10 "$SERVER/health")
check "health auth" "$(echo "$H" | js 'v=>(v.data??v).auth')" required
check "health managedRuns" "$(echo "$H" | js 'v=>(v.data??v).managedRuns')" off
check "health protocol" "$(echo "$H" | js 'v=>(v.data??v).protocolVersion')" "$EXPECT_PROTOCOL"
grep -q "managed runs: off" "$R/backend.log" && ok "startup log says managed runs off" || no "startup log says managed runs off"
check "anonymous GET /me" "$(code "$SERVER/me")" 401
check "anonymous POST /runs" "$(code -X POST "$SERVER/runs" -H 'Content-Type: application/json' -d '{}')" 401
check "owner POST /runs refused" "$(code -X POST "$SERVER/runs" -H "Authorization: Bearer $OWNER_TOKEN" -H 'Content-Type: application/json' -d '{}')" 403
check "owner POST /runs/claim refused" "$(code -X POST "$SERVER/runs/claim" -H "Authorization: Bearer $OWNER_TOKEN" -H 'Content-Type: application/json' -d '{}')" 403
check "backend listens on loopback only" "$(lsof -nP -iTCP:$PORT -sTCP:LISTEN | awk 'NR>1{print $9}' | sort -u | tr '\n' ' ')" "127.0.0.1:$PORT "

for f in "$DATA"/pilot.sqlite-wal "$DATA"/pilot.sqlite-shm "$DATA"/pilot.sqlite.lock; do [ -e "$f" ] && check "$(basename "$f") is private" "$(private "$f")" private; done
echo "== 1. owner enrolls, creates projects, invites"
printf '%s\n' "$OWNER_TOKEN" | ycs_owner login --server "$SERVER" --token - >/dev/null 2>"$R/err" && ok "owner login (token from stdin)" || no "owner login" "$(head -c 200 "$R/err")"
check "owner whoami role" "$(ycs_owner whoami --api "$SERVER" --json 2>/dev/null | js 'v=>v.me?.role')" owner
ycs_owner project create --api "$SERVER" --slug "$PROJECT" --name "Founder trial" >/dev/null 2>"$R/err" && ok "create $PROJECT" || no "create $PROJECT" "$(head -c 200 "$R/err")"
ycs_owner project create --api "$SERVER" --slug owner-control --name "Owner control" >/dev/null 2>"$R/err" && ok "create owner-control" || no "create owner-control" "$(head -c 200 "$R/err")"
INVITE=$(ycs_owner invite --role member --api "$SERVER" --json 2>/dev/null | js 'v=>v.code')
[ -n "$INVITE" ] && [ "$INVITE" != PARSE_ERROR ] && ok "member invite issued (not printed)" || no "member invite issued"
grep -rq "$OWNER_TOKEN" "$R/owner" --include='*.json' 2>/dev/null && no "owner token absent from the checkout" || ok "owner token absent from the checkout"

echo "== 2. Adam enrolls with the invite"
printf '%s\n' "$INVITE" | ycs_adam login --server "$SERVER" --invite - --handle adam --name Adam >/dev/null 2>"$R/err" && ok "adam login (invite from stdin)" || no "adam login" "$(head -c 200 "$R/err")"
check "adam whoami handle" "$(ycs_adam whoami --api "$SERVER" --json 2>/dev/null | js 'v=>v.me?.developer?.handle')" adam
check "adam whoami role" "$(ycs_adam whoami --api "$SERVER" --json 2>/dev/null | js 'v=>v.me?.role')" member
ycs_adam access --project "$PROJECT" --api "$SERVER" >/dev/null 2>&1 && no "adam has no project access before sharing" || ok "adam has no project access before sharing"
printf '%s\n' "$INVITE" | ycs_adam login --server "$SERVER" --invite - --handle adam2 --name Again >/dev/null 2>&1 && no "invite is single-use" || ok "invite is single-use"

echo "== 3. owner shares the trial and registers a test client"
ycs_owner share --api "$SERVER" --project "$PROJECT" --with adam >/dev/null 2>"$R/err" && ok "share $PROJECT with adam" || no "share" "$(head -c 200 "$R/err")"
ycs_owner register --api "$SERVER" --project "$PROJECT" --provider other --origin test_client --key test:owner:trial --name "Owner trial" >/dev/null 2>"$R/err" && ok "owner test client registered" || no "owner register" "$(head -c 200 "$R/err")"

echo "== 4. Adam: visibility, registration, identity"
ycs_adam access --api "$SERVER" --project "$PROJECT" >/dev/null 2>&1 && ok "adam sees $PROJECT" || no "adam sees $PROJECT"
ycs_adam access --api "$SERVER" --project owner-control >/dev/null 2>&1 && no "adam denied owner-control" || ok "adam denied owner-control"
ycs_adam register --api "$SERVER" --project "$PROJECT" --provider other --origin test_client --key test:adam:trial --name "Adam trial" >/dev/null 2>"$R/err" && ok "adam test client registered" || no "adam register" "$(head -c 200 "$R/err")"
OWNER_AGENT=$(node -e "console.log(require('$R/owner/.ycs/session.json').agentId)" 2>/dev/null)
ADAM_AGENT=$(node -e "console.log(require('$R/adam/.ycs/session.json').agentId)" 2>/dev/null)
[ -n "$OWNER_AGENT" ] && [ -n "$ADAM_AGENT" ] && [ "$OWNER_AGENT" != "$ADAM_AGENT" ] && ok "distinct agent ids" || no "distinct agent ids"
check "owner session file mode" "$(private "$R/owner/.ycs/session.json")" private
check "adam session file mode" "$(private "$R/adam/.ycs/session.json")" private
check "adam credentials file mode" "$(private "$R/home-adam/credentials.json")" private
(cd "$R/adam" && git check-ignore -q .ycs/session.json) && ok "session file is git-ignored" || no "session file is git-ignored"
ycs_adam diagnose --api "$SERVER" >"$R/diag.txt" 2>&1 && ok "adam diagnose" || no "adam diagnose" "$(tail -c 300 "$R/diag.txt")"
ycs_adam agents --api "$SERVER" >/dev/null 2>&1 && ok "adam agents" || no "adam agents"

echo "== 5. delivery: owner sends while Adam's client is closed"
ycs_owner send --api "$SERVER" --to test:adam:trial --body "**[Owner test]** Question — confirm $REF" >/dev/null 2>"$R/err" && ok "owner send" || no "owner send" "$(head -c 200 "$R/err")"
ID=$(ycs_adam inbox --api "$SERVER" --json 2>/dev/null | js 'v=>(v.messages??v).find(m=>m.body.includes("'$REF'"))?.id')
[ -n "$ID" ] && [ "$ID" != PARSE_ERROR ] && ok "adam received the message after reopening" || no "adam received the message"
ycs_adam ack "$ID" --api "$SERVER" --note "Trial received" >/dev/null 2>"$R/err" && ok "adam ack" || no "adam ack" "$(head -c 200 "$R/err")"
ycs_adam send --api "$SERVER" --to test:owner:trial --reply "$ID" --body "**[Adam test]** Update — received $REF" >/dev/null 2>"$R/err" && ok "adam reply" || no "adam reply" "$(head -c 200 "$R/err")"
REPLY_ID=$(ycs_owner inbox --api "$SERVER" --json 2>/dev/null | js 'v=>(v.messages??v).find(m=>m.body.includes("received '$REF'"))?.id')
[ -n "$REPLY_ID" ] && [ "$REPLY_ID" != PARSE_ERROR ] && ok "owner received the reply" || no "owner received the reply"
ycs_owner ack "$REPLY_ID" --api "$SERVER" --note "Reply received" >/dev/null 2>"$R/err" && ok "owner ack" || no "owner ack" "$(head -c 200 "$R/err")"
N=$(ycs_owner thread --api "$SERVER" --with test:adam:trial --json 2>/dev/null | js 'v=>(v.messages??v).length')
check "thread has exactly one message each way" "$N" 2
check "adam pending inbox empty after reconnect" "$(ycs_adam inbox --api "$SERVER" --json 2>/dev/null | js 'v=>(v.messages??v).length')" 0
check "owner pending inbox empty" "$(ycs_owner inbox --api "$SERVER" --json 2>/dev/null | js 'v=>(v.messages??v).length')" 0

echo "== 6. Adam revokes his agent credential"
CRED=$(ycs_adam tokens --api "$SERVER" --json 2>/dev/null | js 'v=>(v.credentials??v).find(c=>c.kind==="agent"&&!c.revokedAt)?.id')
[ -n "$CRED" ] && [ "$CRED" != PARSE_ERROR ] && ok "found adam's agent credential" || no "found adam's agent credential"
ycs_adam tokens revoke "$CRED" --api "$SERVER" >/dev/null 2>"$R/err" && ok "revoke" || no "revoke" "$(head -c 200 "$R/err")"
ycs_adam inbox --api "$SERVER" >"$R/err" 2>&1 && no "revoked agent refused" "$(head -c 200 "$R/err")" || { grep -qiE "401|unauth|revoked" "$R/err" && ok "revoked agent refused (401)" || no "revoked agent refused with 401" "$(head -c 200 "$R/err")"; }
ycs_owner inbox --api "$SERVER" >/dev/null 2>&1 && ok "owner client unaffected" || no "owner client unaffected"
# Everyone shares the proxy's address in the pilot (loopback here): a revoked client that keeps
# retrying must not lock the founders out.
for i in $(seq 1 25); do ycs_adam inbox --api "$SERVER" >/dev/null 2>&1; done
ycs_owner inbox --api "$SERVER" >/dev/null 2>&1 && ok "owner still served after 25 failed retries from the same address" || no "owner still served after 25 failed retries from the same address"

echo "== backup and offline restore"
B=$DATA/backups/rehearsal.sqlite
(cd "$HOSTDIR" && env "${hostenv[@]}" corepack pnpm -s --filter @ycs/backend backup create --out "$B" >/dev/null 2>"$R/err") && ok "online backup" || no "online backup" "$(head -c 300 "$R/err")"
(cd "$HOSTDIR" && env "${hostenv[@]}" corepack pnpm -s --filter @ycs/backend backup verify "$B" >"$R/verify.txt" 2>&1) && ok "backup verifies" || no "backup verifies" "$(head -c 300 "$R/verify.txt")"
check "backup file is private" "$(private "$B")" private

echo "== stop the rehearsal backend (pid $BACKEND_PID)"
[ -n "$BACKEND_PID" ] && kill "$BACKEND_PID" 2>/dev/null; BACKEND_PID=; sleep 1
curl -fsS --max-time 1 "$SERVER/health" >/dev/null 2>&1 && no "backend stopped" || ok "backend stopped"
RD=$DATA/restored; mkdir -p -m 700 "$RD"
(cd "$HOSTDIR" && env "${hostenv[@]}" YCS_DB=$RD/pilot.sqlite corepack pnpm -s --filter @ycs/backend backup restore "$B" >/dev/null 2>"$R/err") && ok "offline restore into a fresh path" || no "offline restore" "$(head -c 300 "$R/err")"
REVOKED=$(node -e "const {DatabaseSync}=require('node:sqlite');const d=new DatabaseSync('$RD/pilot.sqlite',{readOnly:true});console.log(d.prepare(\"SELECT COUNT(*) n FROM credentials WHERE revoked_at IS NOT NULL\").get().n)" 2>/dev/null)
check "restored copy keeps the revocation" "$REVOKED" 1
check "restored database is private" "$(private "$RD/pilot.sqlite")" private
unset OWNER_TOKEN INVITE
echo; echo "RESULT: $PASS passed, $FAIL failed (build ${SHA:0:12})"
[ "$FAIL" -eq 0 ]
