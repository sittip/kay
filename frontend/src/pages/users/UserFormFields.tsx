// File: frontend/src/pages/users/UserFormFields.tsx
// Fields shared by "create user" and "edit user".
import { useMemo } from 'react';
import type { FieldErrors, UseFormRegister } from 'react-hook-form';
import { z } from 'zod';
import type { Schemas } from '@/api/client';
import { Input, Select } from '@/components/ui/input';
import { FormField } from '@/components/ui/label';
import type { I18n } from '@/i18n/I18nProvider';
import { useI18n } from '@/i18n/I18nProvider';
import { CODE_PATTERN, EMAIL_PATTERN, PHONE_PATTERN } from '@/lib/errors';

export function userFormSchema(t: I18n['t']) {
  return z.object({
    employeeCode: z.string().trim().max(30).regex(CODE_PATTERN, t('validation.code')),
    email: z
      .string()
      .trim()
      .max(254)
      .refine((v) => v === '' || EMAIL_PATTERN.test(v), t('validation.email')),
    fullName: z.string().trim().min(2, t('validation.minLength', { min: 2 })).max(150),
    fullNameTh: z.string().trim().max(150),
    phone: z.string().trim().max(30).regex(PHONE_PATTERN, t('validation.phone')),
    position: z.string().trim().max(100),
    roleId: z.string().min(1, t('validation.required')),
    departmentId: z.string(),
    locale: z.enum(['th', 'en']),
  });
}

export type UserFormValues = z.infer<ReturnType<typeof userFormSchema>>;
export const USER_FORM_FIELDS = ['employeeCode', 'email', 'fullName', 'fullNameTh', 'phone', 'position', 'roleId', 'departmentId', 'locale'] as const;

export const emptyUserForm: UserFormValues = {
  employeeCode: '',
  email: '',
  fullName: '',
  fullNameTh: '',
  phone: '',
  position: '',
  roleId: '',
  departmentId: '',
  locale: 'th',
};

export function userToForm(user: Schemas['UserDto']): UserFormValues {
  return {
    employeeCode: user.employeeCode ?? '',
    email: user.email ?? '',
    fullName: user.fullName,
    fullNameTh: user.fullNameTh ?? '',
    phone: user.phone ?? '',
    position: user.position ?? '',
    roleId: user.role.id,
    departmentId: user.department?.id ?? '',
    locale: user.locale,
  };
}

/** Form values -> API body: empty optional strings become null. */
export function formToBody(values: UserFormValues) {
  const orNull = (v: string) => (v.trim() === '' ? null : v.trim());
  return {
    employeeCode: orNull(values.employeeCode),
    email: orNull(values.email)?.toLowerCase() ?? null,
    fullName: values.fullName.trim(),
    fullNameTh: orNull(values.fullNameTh),
    phone: orNull(values.phone),
    position: orNull(values.position),
    roleId: values.roleId,
    departmentId: orNull(values.departmentId),
    locale: values.locale,
  };
}

export function UserFormFields({
  register,
  errors,
  roles,
  departments,
  disabled,
  lockEmail,
  lockRole,
  allowSuperAdmin,
}: {
  register: UseFormRegister<UserFormValues>;
  errors: FieldErrors<UserFormValues>;
  roles: Schemas['RoleDto'][];
  departments: Schemas['DepartmentDto'][];
  disabled?: boolean;
  lockEmail?: boolean;
  lockRole?: boolean;
  allowSuperAdmin: boolean;
}) {
  const { t, pick } = useI18n();
  const roleOptions = useMemo(() => roles.filter((r) => allowSuperAdmin || r.code !== 'SUPER_ADMIN'), [roles, allowSuperAdmin]);
  const field = (name: keyof UserFormValues) => ({ id: `user-${name}`, 'aria-invalid': Boolean(errors[name]), disabled, ...register(name) });

  return (
    <fieldset className="grid gap-4 sm:grid-cols-2" disabled={disabled}>
      <FormField id="user-fullName" label={t('user.fullName')} required error={errors.fullName?.message}>
        <Input {...field('fullName')} />
      </FormField>
      <FormField id="user-fullNameTh" label={t('user.fullNameTh')} error={errors.fullNameTh?.message}>
        <Input {...field('fullNameTh')} />
      </FormField>
      <FormField id="user-email" label={t('user.email')} error={errors.email?.message} hint={lockEmail ? t('user.linked') : undefined}>
        <Input type="email" {...field('email')} disabled={disabled || lockEmail} />
      </FormField>
      <FormField id="user-employeeCode" label={t('user.employeeCode')} error={errors.employeeCode?.message}>
        <Input {...field('employeeCode')} />
      </FormField>
      <FormField id="user-roleId" label={t('user.role')} required error={errors.roleId?.message}>
        <Select {...field('roleId')} disabled={disabled || lockRole}>
          <option value="">—</option>
          {roleOptions.map((r) => (
            <option key={r.id} value={r.id}>
              {pick(r.name, r.nameTh)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="user-departmentId" label={t('user.department')} error={errors.departmentId?.message}>
        <Select {...field('departmentId')}>
          <option value="">—</option>
          {departments.map((d) => (
            <option key={d.id} value={d.id}>
              {d.code} · {pick(d.name, d.nameTh)}
            </option>
          ))}
        </Select>
      </FormField>
      <FormField id="user-position" label={t('user.position')} error={errors.position?.message}>
        <Input {...field('position')} />
      </FormField>
      <FormField id="user-phone" label={t('user.phone')} error={errors.phone?.message}>
        <Input type="tel" {...field('phone')} />
      </FormField>
      <FormField id="user-locale" label={t('user.locale')}>
        <Select {...field('locale')}>
          <option value="th">{t('lang.th')}</option>
          <option value="en">{t('lang.en')}</option>
        </Select>
      </FormField>
    </fieldset>
  );
}
