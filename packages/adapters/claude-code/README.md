# Claude Code lifecycle integration

Copy [`examples/claude-code/settings.local.json`](../../../examples/claude-code/settings.local.json)
to `.claude/settings.local.json` in your own worktree and fill in the placeholders (the `env` block
sets the variables in [the collector guide](../../collector/README.md); hooks inherit it). The
command path is the YCS checkout, not your worktree:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /ABSOLUTE/PATH/TO/agent-platform-ycs/packages/collector/bin/ycs-hook.mjs",
            "timeout": 10
          }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /ABSOLUTE/PATH/TO/agent-platform-ycs/packages/collector/bin/ycs-hook.mjs",
            "timeout": 10
          }
        ]
      }
    ],
    "PostToolUse": [
      {
        "matcher": "Write|Edit|MultiEdit",
        "hooks": [
          {
            "type": "command",
            "command": "node /ABSOLUTE/PATH/TO/agent-platform-ycs/packages/collector/bin/ycs-hook.mjs",
            "timeout": 10
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node /ABSOLUTE/PATH/TO/agent-platform-ycs/packages/collector/bin/ycs-hook.mjs",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

The example file also has a `StopFailure` hook and a status line, which report plan limits so work can
be handed over in time (see [Usage limits](../../collector/README.md#usage-limits-protocol-1100)).

The local settings file stays out of Git. The collector checks the hook's
`cwd` against the exact configured Git root before sending anything. At a
prompt checkpoint, pending messages appear as a context reminder. Claude
must use the MCP inbox tool or CLI to retrieve and acknowledge them. Hooks
do not awaken an idle session.
