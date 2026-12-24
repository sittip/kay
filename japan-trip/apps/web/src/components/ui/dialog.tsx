import * as D from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { Button } from './button';
import { FormError } from './field';

/** A sheet from the bottom on phones, a centered dialog on larger screens. */
export function Dialog({ open, onClose, title, description, children, className }: { open: boolean; onClose: () => void; title: string; description?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <D.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-navy-950/50" />
        <D.Content {...(description ? {} : { 'aria-describedby': undefined })} className={cn('fixed inset-x-0 bottom-0 z-50 max-h-[92dvh] overflow-y-auto rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl sm:inset-x-auto sm:top-1/2 sm:bottom-auto sm:left-1/2 sm:w-[calc(100%-2rem)] sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-xl', className)}>
          <div className="mb-4 flex items-start justify-between gap-4">
            <div>
              <D.Title className="font-display text-xl font-bold text-navy-900">{title}</D.Title>
              {description && <D.Description className="mt-1 text-sm text-muted">{description}</D.Description>}
            </div>
            <D.Close asChild><Button variant="ghost" size="icon" aria-label="Close" className="-mt-1 -mr-2"><X /></Button></D.Close>
          </div>
          {children}
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

/** A button that asks first. `confirm` may throw; the message then shows in the dialog. */
export function ConfirmButton({ children, title, description, action, confirm, reason, ...button }: {
  children: ReactNode; title: string; description: string; action: string; confirm: (reason: string) => Promise<unknown>; reason?: string;
} & Pick<React.ComponentProps<typeof Button>, 'variant' | 'size' | 'className' | 'disabled' | 'aria-label'>) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await confirm(text.trim());
      setOpen(false);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Button write variant="danger" {...button} onClick={() => { setOpen(true); setError(null); setText(''); }}>{children}</Button>
      <Dialog open={open} onClose={() => setOpen(false)} title={title} description={description}>
        <div className="space-y-4">
          {reason && (
            <label className="block text-sm font-medium text-navy-900">{reason}
              <input value={text} onChange={(e) => setText(e.target.value)} maxLength={300} className="mt-1 h-11 w-full rounded-md border border-navy-200 px-3 text-base font-normal" />
            </label>
          )}
          <FormError>{error}</FormError>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setOpen(false)}>Keep it</Button>
            <Button write variant="accent" busy={busy} disabled={!!reason && !text.trim()} onClick={run}>{action}</Button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
