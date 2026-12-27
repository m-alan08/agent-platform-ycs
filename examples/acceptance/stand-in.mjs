// In place of the providers' programs in the rehearsal `programs`. It calls no model. It answers from
// files that the harness wrote, in the form of `claude -p` and of `codex exec`.
//   node stand-in.mjs claude|codex <folder with the answers> <the provider's own arguments>
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [who, dir, ...args] = process.argv.slice(2);
const after = (option) => args[args.indexOf(option) + 1];
const say = (o) => console.log(JSON.stringify(o));
const answer = (name) => {
  const { writeFiles = [], ...output } = JSON.parse(readFileSync(join(dir, `${name}.json`)));
  for (const f of writeFiles) writeFileSync(f.path, f.content);
  return { acknowledged: true, outcome: 'completed', ...output };
};
/** An older version, once: the executor then starts it again by itself. */
const old = () => {
  try {
    mkdirSync(join(dir, 'was-old'));
    return true;
  } catch {
    return false;
  }
};

if (existsSync(join(dir, 'hang'))) {
  // Works on and on, and does not listen to a polite end.
  process.on('SIGTERM', () => {});
  setInterval(() => {}, 1000);
} else if (who === 'codex' && args[0] === 'sandbox') {
  process.exit(0);
} else if (who === 'codex') {
  writeFileSync(after('-o'), JSON.stringify(answer('review')));
  say({ type: 'thread.started', thread_id: 'stand-in' });
  say({ type: 'turn.completed' });
} else if (old()) {
  console.error("error: unknown option '--effort'");
  process.exit(1);
} else {
  const plan = 'plan' in JSON.parse(after('--json-schema')).properties;
  say({
    type: 'result',
    session_id: 'stand-in',
    structured_output: answer(plan ? 'plan' : 'implement'),
  });
}
