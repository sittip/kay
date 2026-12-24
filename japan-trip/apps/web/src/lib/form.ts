import { useState, type FormEvent } from 'react';
import type { z } from 'zod';
import { ApiFailure } from './api';

type Values = Record<string, any>;

/** Validates with the schema the server uses; the server's own field errors land on the same fields. */
export function useForm<S extends z.ZodType>(schema: S, initial: Values, prepare: (v: Values) => Values = (v) => v) {
  const [values, setValues] = useState<Values>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const set = (patch: Values) => {
    setValues((v) => ({ ...v, ...patch }));
    setErrors((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !(k.split('.')[0]! in patch))));
  };
  const field = (name: string) => ({
    name, value: (values[name] ?? '') as string, error: errors[name],
    onChange: (e: { target: { value: string } }) => set({ [name]: e.target.value }),
  });
  const submit = (send: (data: z.output<S>) => Promise<unknown>) => async (e: FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (busy) return;
    setFailure(null);
    const input = Object.fromEntries(Object.entries(prepare(values)).map(([k, v]) => [k, v === '' ? undefined : v]));
    const r = schema.safeParse(input);
    const show = (issues: { path: string; message: string }[]) => {
      setErrors(Object.fromEntries(issues.map((i) => [i.path, i.message]).reverse()));
      const orphan = issues.find((i) => !(i.path.split('.')[0]! in values));
      if (orphan) setFailure(`${orphan.path}: ${orphan.message}`);
      requestAnimationFrame(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
    };
    if (!r.success) return show(r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.code === 'invalid_type' && input[String(i.path[0])] === undefined ? 'Required' : i.message })));
    setBusy(true);
    try {
      await send(r.data);
    } catch (err) {
      if (err instanceof ApiFailure && err.details.length) show(err.details);
      else setFailure(err instanceof Error ? err.message : 'Something went wrong. Try again');
    } finally {
      setBusy(false);
    }
  };
  return { values, set, field, submit, errors, failure, busy };
}
