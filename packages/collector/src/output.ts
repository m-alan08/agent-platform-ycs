export function hookOutput(event: unknown, context: string): object {
  return { hookSpecificOutput: { hookEventName: event, additionalContext: context } };
}
