#!/usr/bin/env node
/**
 * Stands in for apps/desktop/speech/dictate.swift, without a microphone. The file DICTATE_SAYS has what it
 * writes: `{ say: [[ms, line], …], stop: [line, …] | null }`. Null: it does not answer "stop".
 */
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [what, language] = process.argv.slice(2);
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
if (what === 'languages') {
  out({ is: 'languages', languages: ['de-DE', 'en-US', 'fr-FR'] });
  process.exit(0);
}
const file = process.env.DICTATE_SAYS;
const { say = [], stop = [{ is: 'end', why: 'stopped' }] } =
  file && existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
let first = true;
createInterface({ input: process.stdin })
  .on('line', (line) => {
    if (file) appendFileSync(`${file}.log`, `${language} ${line}\n`);
    if (first) {
      first = false;
      for (const [ms, o] of say) setTimeout(() => (o === 'crash' ? process.exit(3) : out(o)), ms);
    } else if (line === 'stop' && stop) {
      for (const o of stop) out(o);
      if (stop.some((o) => o.is === 'end')) process.exit(0);
    }
  })
  .on('close', () => process.exit(0));
setInterval(() => {}, 1_000);
