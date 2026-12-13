# Claude Code lifecycle integration

Set the variables in [the collector guide](../../collector/README.md) in the
Claude Code process and create a project-local `.claude/settings.local.json`
in your own worktree. Substitute its absolute path below:

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "corepack pnpm --dir /ABSOLUTE/WORKTREE --filter @ycs/collector hook",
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
            "command": "corepack pnpm --dir /ABSOLUTE/WORKTREE --filter @ycs/collector hook",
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
            "command": "corepack pnpm --dir /ABSOLUTE/WORKTREE --filter @ycs/collector hook",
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
            "command": "corepack pnpm --dir /ABSOLUTE/WORKTREE --filter @ycs/collector hook",
            "timeout": 10
          }
        ]
      }
    ]
  }
}
```

The local settings file stays out of Git. The collector checks the hook's
`cwd` against the exact configured Git root before sending anything. At a
prompt checkpoint, pending messages appear as a context reminder. Claude
must use the MCP inbox tool or CLI to retrieve and acknowledge them. Hooks
do not awaken an idle session.
