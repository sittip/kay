// File: frontend/src/pages/system/SettingsPage.tsx
// System settings (settings.manage). Each setting is edited with a control for its type; the API
// validates the value per key, so its message is shown when a value is refused.
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { isApiError } from '@/api/client';
import { type SystemSetting, useSettings, useUpdateSetting } from '@/api/system';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, PageHeader, Skeleton } from '@/components/ui/feedback';
import { Input, Select, Textarea } from '@/components/ui/input';
import { useI18n } from '@/i18n/I18nProvider';
import type { MessageKey } from '@/i18n/messages';
import { toastError } from '@/lib/errors';

/** Fixed choices of STRING settings (same lists as the API's setting-rules.ts). */
export const SETTING_CHOICES: Record<string, string[]> = {
  'locale.default': ['th', 'en'],
  'locale.calendar': ['BE', 'CE'],
  'stock.capacity_mode': ['BLOCK', 'WARN', 'OFF'],
};

/** Text in the form -> JSON value for the API; an error key when the text is not a value of that type. */
export function parseSettingInput(valueType: string, text: string): { value: SystemSetting['value'] } | { error: MessageKey } {
  switch (valueType) {
    case 'NUMBER':
      return /^-?\d+$/.test(text.trim()) ? { value: Number(text.trim()) } : { error: 'validation.integer' };
    case 'BOOLEAN':
      return { value: text === 'true' };
    case 'JSON':
      try {
        const parsed: unknown = JSON.parse(text);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return { error: 'settings.jsonObject' };
        return { value: parsed as Record<string, unknown> };
      } catch {
        return { error: 'settings.jsonObject' };
      }
    default:
      return text.trim() === '' ? { error: 'validation.required' } : { value: text.trim() };
  }
}

export const settingToText = (s: SystemSetting): string => (s.valueType === 'JSON' ? JSON.stringify(s.value, null, 2) : String(s.value));

function SettingRow({ setting }: { setting: SystemSetting }) {
  const { t, dateTime } = useI18n();
  const save = useUpdateSetting();
  const [text, setText] = useState(() => settingToText(setting));
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setText(settingToText(setting)), [setting]);
  const dirty = text !== settingToText(setting);
  const id = `setting-${setting.key}`;
  const choices = SETTING_CHOICES[setting.key];

  // A stale error must not stay on screen once the value is being corrected.
  const onEdit = (next: string) => {
    setText(next);
    setError(null);
  };

  const onSave = async () => {
    const parsed = parseSettingInput(setting.valueType, text);
    if ('error' in parsed) {
      setError(t(parsed.error));
      return;
    }
    setError(null);
    try {
      await save.mutateAsync({ key: setting.key, value: parsed.value, version: setting.version });
      toast.success(t('common.saved'));
    } catch (err) {
      if (isApiError(err, 'PRECONDITION_FAILED')) toast.warning(t('common.conflict'));
      else if (isApiError(err, 'VALIDATION_ERROR')) setError((err as Error).message);
      else toastError(err, (rid) => t('common.requestId', { id: rid }));
    }
  };

  return (
    <div data-testid={`setting-${setting.key}`} className="grid gap-2 border-b py-4 last:border-b-0 md:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_auto] md:items-start">
      <div>
        <label htmlFor={id} className="font-mono text-sm font-medium">
          {setting.key}
        </label>
        <p className="text-xs text-muted-foreground">{setting.description}</p>
        <p className="text-[11px] text-muted-foreground">
          {t('common.updatedAt')}: {dateTime(setting.updatedAt)}
          {setting.updatedByName ? ` · ${setting.updatedByName}` : ''}
        </p>
      </div>
      <div>
        {setting.valueType === 'BOOLEAN' ? (
          <Select id={id} value={text} disabled={!setting.editable} onChange={(e) => onEdit(e.target.value)}>
            <option value="true">{t('settings.on')}</option>
            <option value="false">{t('settings.off')}</option>
          </Select>
        ) : choices ? (
          <Select id={id} value={text} disabled={!setting.editable} onChange={(e) => onEdit(e.target.value)}>
            {choices.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
        ) : setting.valueType === 'JSON' ? (
          <Textarea id={id} rows={6} className="font-mono text-xs" value={text} disabled={!setting.editable} onChange={(e) => onEdit(e.target.value)} />
        ) : (
          <Input
            id={id}
            inputMode={setting.valueType === 'NUMBER' ? 'numeric' : undefined}
            value={text}
            disabled={!setting.editable}
            aria-invalid={!!error}
            onChange={(e) => onEdit(e.target.value)}
          />
        )}
        {error && (
          <p role="alert" className="mt-1 text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex gap-2 md:justify-end">
        <Button
          variant="outline"
          disabled={!dirty || save.isPending}
          onClick={() => {
            setText(settingToText(setting));
            setError(null);
          }}
        >
          {t('common.cancel')}
        </Button>
        <Button disabled={!dirty || !setting.editable || save.isPending} onClick={() => void onSave()}>
          {save.isPending ? t('common.saving') : t('common.save')}
        </Button>
      </div>
    </div>
  );
}

export function SettingsPage() {
  const { t } = useI18n();
  const settings = useSettings();
  const groups = new Map<string, SystemSetting[]>();
  for (const s of settings.data ?? []) {
    const group = s.key.split('.')[0];
    groups.set(group, [...(groups.get(group) ?? []), s]);
  }

  return (
    <>
      <PageHeader title={t('settings.title')} description={t('settings.subtitle')} />
      {settings.isPending ? (
        <Skeleton className="h-64" />
      ) : settings.error ? (
        <Alert variant="error">{(settings.error as Error).message}</Alert>
      ) : settings.data.length === 0 ? (
        <Alert>{t('common.empty')}</Alert>
      ) : (
        <div className="space-y-6">
          {[...groups.entries()].map(([group, items]) => (
            <Card key={group}>
              <CardHeader>
                <CardTitle className="capitalize">{group}</CardTitle>
              </CardHeader>
              <CardContent>
                {items.map((s) => (
                  <SettingRow key={s.key} setting={s} />
                ))}
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
