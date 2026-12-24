#!/bin/sh
# Ubuntu 24.04 and newer do not let programs build the lock that Claude Code and Codex put around code
# (docs/runtime.md). This allows it for bubblewrap alone. Run it with sudo; it is safe to run twice.
set -eu
rules=/etc/apparmor.d
[ -d "$rules" ] || { echo 'This system has no AppArmor: nothing to allow.'; exit 0; }
# Ubuntu's own rule for bubblewrap allows the outer lock and refuses the one inside it.
if [ -e "$rules/bwrap-userns-restrict" ] && [ ! -e "$rules/disable/bwrap-userns-restrict" ]; then
  mkdir -p "$rules/disable"
  ln -s "$rules/bwrap-userns-restrict" "$rules/disable/"
  apparmor_parser -R "$rules/bwrap-userns-restrict" 2>/dev/null || true
fi
cat >"$rules/ycs-bwrap" <<'EOF'
abi <abi/4.0>,
include <tunables/global>
profile ycs-bwrap /usr/bin/bwrap flags=(unconfined) {
  userns,
}
EOF
apparmor_parser -r "$rules/ycs-bwrap"
echo 'Allowed. Start the worker again.'
