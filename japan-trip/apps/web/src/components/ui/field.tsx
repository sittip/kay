import { useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const control = 'w-full rounded-md border border-navy-200 bg-white px-3 text-base text-ink placeholder:text-navy-500/70 aria-invalid:border-bad md:text-[15px] disabled:bg-navy-50 disabled:text-muted';

interface Common { label: string; error?: string | undefined; hint?: ReactNode; hideLabel?: boolean; wrap?: string }
function Field({ id, label, error, hint, hideLabel, wrap, children }: Common & { id: string; children: ReactNode }) {
  return (
    <div className={cn('min-w-0', wrap)}>
      <label htmlFor={id} className={cn('mb-1 block text-sm font-medium text-navy-900', hideLabel && 'sr-only')}>{label}</label>
      {children}
      {error ? <p id={`${id}-note`} className="mt-1 text-sm text-bad">{error}</p> : hint ? <p id={`${id}-note`} className="mt-1 text-sm text-muted">{hint}</p> : null}
    </div>
  );
}
const a11y = (id: string, error?: string, hint?: ReactNode) => ({ id, 'aria-invalid': error ? true : undefined, 'aria-describedby': error || hint ? `${id}-note` : undefined });

export function Input({ label, error, hint, hideLabel, wrap, className, ...p }: Common & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return <Field {...{ id, label, error, hint, hideLabel, wrap }}><input {...a11y(id, error, hint)} className={cn(control, 'h-11 md:h-10', className)} {...p} /></Field>;
}
/** Text keyboard with digits: type="number" drops the comma/point handling we rely on. */
export const MoneyInput = (p: Parameters<typeof Input>[0]) => <Input inputMode="decimal" autoComplete="off" {...p} />;
export function Select({ label, error, hint, hideLabel, wrap, className, children, ...p }: Common & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return <Field {...{ id, label, error, hint, hideLabel, wrap }}><select {...a11y(id, error, hint)} className={cn(control, 'h-11 pr-8 md:h-10', className)} {...p}>{children}</select></Field>;
}
export function Textarea({ label, error, hint, hideLabel, wrap, className, ...p }: Common & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return <Field {...{ id, label, error, hint, hideLabel, wrap }}><textarea rows={3} {...a11y(id, error, hint)} className={cn(control, 'py-2', className)} {...p} /></Field>;
}
export function Checkbox({ label, hint, ...p }: { label: ReactNode; hint?: string } & Omit<InputHTMLAttributes<HTMLInputElement>, 'type'>) {
  return (
    <label className="flex min-h-11 items-center gap-3 md:min-h-9">
      <input type="checkbox" className="size-5 shrink-0 accent-navy-900" {...p} />
      <span>{label}{hint && <span className="block text-sm text-muted">{hint}</span>}</span>
    </label>
  );
}
export function Segmented<T extends string>({ label, value, onChange, options, disabled }: { label: string; value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; disabled?: boolean }) {
  const name = useId();
  return (
    <fieldset disabled={disabled} className="min-w-0">
      <legend className="mb-1 text-sm font-medium text-navy-900">{label}</legend>
      <div className="flex rounded-md bg-navy-100 p-1">
        {options.map((o) => (
          <label key={o.value} className="flex h-9 flex-1 items-center justify-center rounded px-2 text-center text-sm leading-tight font-medium text-navy-700 has-checked:bg-white has-checked:text-navy-900 has-checked:shadow-sm has-focus-visible:outline-2 has-focus-visible:outline-series-1 md:h-8">
            <input type="radio" className="sr-only" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
export const FormError = ({ children }: { children: string | null }) => (children ? <p role="alert" className="rounded-md bg-bad-soft px-3 py-2 text-sm text-bad">{children}</p> : null);
