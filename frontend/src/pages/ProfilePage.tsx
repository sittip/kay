// File: frontend/src/pages/ProfilePage.tsx
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { useUpdateMe } from '@/api/hooks';
import { useAuth } from '@/auth/AuthProvider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { PageHeader } from '@/components/ui/feedback';
import { Input, Select } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useI18n } from '@/i18n/I18nProvider';
import type { Locale, MessageKey } from '@/i18n/messages';
import { permissionLabel } from '@/i18n/permissions';
import { PHONE_PATTERN, toastError } from '@/lib/errors';

export function ProfilePage() {
  const { me } = useAuth();
  const { t, pick, dateTime, locale, setLocale } = useI18n();
  const updateMe = useUpdateMe();
  const [phone, setPhone] = useState(me?.phone ?? '');
  const [lang, setLang] = useState<Locale>(me?.locale ?? locale);
  useEffect(() => {
    setPhone(me?.phone ?? '');
    setLang(me?.locale ?? 'th');
  }, [me]);
  if (!me) return null;

  const phoneError = PHONE_PATTERN.test(phone) ? undefined : t('validation.phone');
  const dirty = phone !== (me.phone ?? '') || lang !== me.locale;

  const save = async () => {
    try {
      await updateMe.mutateAsync({ phone: phone.trim() || null, locale: lang });
      setLocale(lang);
      toast.success(t('common.saved'));
    } catch (err) {
      toastError(err, (id) => t('common.requestId', { id }));
    }
  };

  const info: Array<[MessageKey, string]> = [
    ['user.email', me.email],
    ['user.employeeCode', me.employeeCode ?? '—'],
    ['user.role', pick(me.role.name, me.role.nameTh)],
    ['user.department', me.department ? pick(me.department.name, me.department.nameTh) : '—'],
    ['user.position', me.position ?? '—'],
    ['profile.lastLogin', dateTime(me.lastLoginAt)],
  ];

  return (
    <div className="space-y-6">
      <PageHeader title={t('profile.title')} description={pick(me.fullName, me.fullNameTh)} />
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardContent className="pt-5">
            <dl className="grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
              {info.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-muted-foreground">{t(label)}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>{t('profile.preferences')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <FormField id="me-locale" label={t('profile.language')}>
              <Select id="me-locale" value={lang} onChange={(e) => setLang(e.target.value as Locale)}>
                <option value="th">{t('lang.th')}</option>
                <option value="en">{t('lang.en')}</option>
              </Select>
            </FormField>
            <FormField id="me-phone" label={t('user.phone')} error={phoneError}>
              <Input id="me-phone" type="tel" value={phone} aria-invalid={Boolean(phoneError)} onChange={(e) => setPhone(e.target.value)} />
            </FormField>
          </CardContent>
          <CardFooter>
            <Button disabled={!dirty || Boolean(phoneError) || updateMe.isPending} onClick={() => void save()}>
              {updateMe.isPending ? t('common.saving') : t('common.save')}
            </Button>
          </CardFooter>
        </Card>
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t('profile.warehouses')}</CardTitle>
          <p className="text-sm text-muted-foreground">{t(`profile.scope.${me.warehouseScope}` as MessageKey)}</p>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('access.warehouse')}</TableHead>
                <TableHead>{t('access.operate')}</TableHead>
                <TableHead>{t('access.adjust')}</TableHead>
                <TableHead>{t('access.custodian')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {me.warehouses.map((w) => (
                <TableRow key={w.id}>
                  <TableCell>
                    <span className="font-medium">{w.code}</span> {pick(w.name, w.nameTh)}
                  </TableCell>
                  <TableCell>{w.canOperate ? '✓' : '—'}</TableCell>
                  <TableCell>{w.canAdjust ? '✓' : '—'}</TableCell>
                  <TableCell>{w.isCustodian ? '✓' : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t('profile.permissions')}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-2">
          {me.permissions.map((p) => (
            <Badge key={p} variant="outline" title={p}>
              {permissionLabel(p, locale)}
            </Badge>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
