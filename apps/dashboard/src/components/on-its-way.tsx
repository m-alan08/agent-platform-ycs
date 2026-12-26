import type { Sending } from '@/lib/optimistic';
import { SentFiles } from './files';

/** A message the server has not agreed to yet, where it will be. */
export function OnItsWay({ message }: { message: Sending }) {
  return (
    <div className="rise flex flex-col items-end gap-2" data-testid="sending">
      {message.files.length > 0 && (
        <SentFiles files={message.files} className="max-w-[85%] justify-end" />
      )}
      {message.text && (
        <p className="max-w-[85%] rounded-3xl bg-raised px-4 py-2.5 break-words whitespace-pre-wrap">
          {message.text}
        </p>
      )}
      <p role="status" className="text-xs text-muted">
        Sending…
      </p>
    </div>
  );
}
