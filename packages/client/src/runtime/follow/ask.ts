/** (1.19.0) A maker's program that is only asked what it knows. It opens no chat of its own. */
import { LineProgram } from '../warm';

type Json = Record<string, unknown>;
const ANSWER_MS = 30_000;

export class AskedProgram {
  private n = 0;
  private waiting = new Map<number, { ok: (r: Json) => void; no: (e: Error) => void }>();
  private over = new AbortController();
  private program: LineProgram;

  constructor(
    bin: string,
    args: string[],
    o: ConstructorParameters<typeof LineProgram>[2],
    private head: object = {},
    says: (m: Json) => void = () => {},
  ) {
    this.program = new LineProgram(bin, args, o, 2000);
    void this.program
      .talk<true>(
        // As long as it lives: it is stopped, never waited for.
        { signal: this.over.signal, timeoutMs: 2 ** 31 - 1 },
        () => {},
        (m) => {
          if (typeof m.method === 'string') return void says(m);
          const w = this.waiting.get(m.id as number);
          this.waiting.delete(m.id as number);
          if (m.error) w?.no(new Error(String((m.error as Json).message ?? 'it refused')));
          else w?.ok((m.result ?? {}) as Json);
          return undefined;
        },
      )
      .then(() => {
        for (const w of this.waiting.values())
          w.no(this.program.error ?? new Error('its program ended'));
        this.waiting.clear();
      });
  }

  get gone() {
    return this.program.gone;
  }
  call = (method: string, params: object = {}): Promise<Json> =>
    new Promise((ok, no) => {
      if (this.gone) return no(this.program.error ?? new Error('its program ended'));
      const id = ++this.n;
      const t = setTimeout(() => {
        this.waiting.delete(id);
        no(new Error(`no answer to ${method}`));
      }, ANSWER_MS);
      const done =
        <T>(f: (x: T) => void) =>
        (x: T) => {
          clearTimeout(t);
          f(x);
        };
      this.waiting.set(id, { ok: done(ok), no: done(no) });
      this.program.send({ ...this.head, id, method, params });
    });
  tell = (method: string) => this.program.send({ ...this.head, method });
  stop = async () => {
    this.over.abort();
    await this.program.stop();
  };
}
