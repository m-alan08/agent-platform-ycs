/** The parts of an answer: just enough Markdown for what an AI writes in a chat. */
const ITEM = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/;

export type Block =
  | { type: 'code' | 'heading' | 'text'; text: string }
  | { type: 'list'; start: number | null; items: string[] };

export function blocksOf(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n');
  let open = false; // the last block still takes lines
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const last = blocks.at(-1);
    const item = ITEM.exec(line);
    if (/^\s*```/.test(line)) {
      const code: string[] = [];
      while (++i < lines.length && !/^\s*```\s*$/.test(lines[i]!)) code.push(lines[i]!);
      blocks.push({ type: 'code', text: code.join('\n') });
      open = false;
    } else if (!line.trim()) {
      open = false;
    } else if (/^#{1,6}\s/.test(line)) {
      blocks.push({ type: 'heading', text: line.replace(/^#+\s+/, '') });
      open = false;
    } else if (item) {
      const start = item[1] ? Number(item[1]) : null;
      if (last?.type === 'list' && (last.start === null) === (start === null))
        last.items.push(item[2]!);
      else blocks.push({ type: 'list', start, items: [item[2]!] });
      open = true;
    } else if (open && last?.type === 'list') {
      last.items[last.items.length - 1] += `\n${line.trim()}`;
    } else if (open && last?.type === 'text') {
      last.text += `\n${line}`;
    } else {
      blocks.push({ type: 'text', text: line });
      open = true;
    }
  }
  return blocks;
}
