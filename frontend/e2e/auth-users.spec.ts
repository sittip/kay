// File: frontend/e2e/auth-users.spec.ts
import { expect, type Page, test } from '@playwright/test';
import { E2E } from './config';
import { mockSupabaseAuth } from './supabase-mock';

async function login(page: Page, email: string, password = E2E.password) {
  await mockSupabaseAuth(page);
  await page.goto('/login');
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน').fill(password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
}

test('rejects a wrong password with a Thai message', async ({ page }) => {
  await login(page, 'admin@example.com', 'wrong-password');
  await expect(page.getByText('อีเมลหรือรหัสผ่านไม่ถูกต้อง')).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);
});

test('redirects to /login when signed out', async ({ page }) => {
  await mockSupabaseAuth(page);
  await page.goto('/users');
  await expect(page).toHaveURL(/\/login$/);
});

test('Super Admin signs in, manages a user and their warehouse access', async ({ page }) => {
  await login(page, 'admin@example.com');
  await expect(page.getByRole('heading', { name: 'สวัสดี ผู้ดูแลระบบ' })).toBeVisible();
  await expect(page.getByTestId('current-user-name')).toHaveText('ผู้ดูแลระบบ');

  // Users list with Thai search
  await page.getByRole('link', { name: 'ผู้ใช้งาน' }).click();
  await expect(page.getByRole('heading', { name: 'ผู้ใช้งาน' })).toBeVisible();
  await page.getByLabel('ค้นหา').fill('สมชาย');
  await expect(page.getByRole('link', { name: 'สมชาย ใจดี' })).toBeVisible();
  await expect(page.getByText('1 รายการ')).toBeVisible();
  await page.getByLabel('ค้นหา').fill('');
  await expect(page).not.toHaveURL(/search=/);

  // Create a user (no invitation: the API has no service-role key in E2E)
  await page.getByRole('button', { name: 'เพิ่มผู้ใช้' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('ชื่อ-นามสกุล (อังกฤษ)').fill('Mali Test');
  await dialog.getByLabel('ชื่อ-นามสกุล (ไทย)').fill('มะลิ ทดสอบ');
  await dialog.getByLabel('อีเมล', { exact: true }).fill('mali.e2e@example.com');
  await dialog.getByLabel('รหัสพนักงาน').fill('EMP-E2E-1');
  await dialog.getByLabel('บทบาท').selectOption({ label: 'เจ้าหน้าที่คลัง' });
  await dialog.getByLabel('ส่งอีเมลเชิญเข้าใช้งาน').uncheck();
  await dialog.getByRole('button', { name: 'สร้าง' }).click();

  await expect(page.getByRole('heading', { name: 'มะลิ ทดสอบ' })).toBeVisible();
  await expect(page.getByText('สร้างผู้ใช้เรียบร้อย')).toBeVisible();

  // Duplicate employee code is reported on the field by the API
  await page.goto('/users');
  await page.getByRole('button', { name: 'เพิ่มผู้ใช้' }).click();
  await page.getByRole('dialog').getByLabel('ชื่อ-นามสกุล (อังกฤษ)').fill('Dup Code');
  await page.getByRole('dialog').getByLabel('รหัสพนักงาน').fill('emp-e2e-1');
  await page.getByRole('dialog').getByLabel('บทบาท').selectOption({ label: 'พนักงาน' });
  await page.getByRole('dialog').getByRole('button', { name: 'สร้าง' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveText('รหัสพนักงานนี้ถูกใช้แล้ว');
  await page.getByRole('dialog').getByRole('button', { name: 'ยกเลิก' }).click();

  // Warehouse access: grant operate on WH-BKK-HQ
  await page.getByLabel('ค้นหา').fill('มะลิ');
  await page.getByRole('link', { name: 'มะลิ ทดสอบ' }).click();
  const access = page.getByTestId('warehouse-access');
  await access.getByLabel('ดำเนินการ WH-BKK-HQ').check();
  await expect(access.getByLabel('ดู WH-BKK-HQ')).toBeChecked();
  await page.getByRole('button', { name: 'บันทึก' }).last().click();
  await expect(page.getByText('บันทึกสิทธิ์คลังเรียบร้อย')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('warehouse-access').getByLabel('ดำเนินการ WH-BKK-HQ')).toBeChecked();
});

test('an employee sees only their menus and is denied the user pages', async ({ page }) => {
  await login(page, 'somchai@example.com');
  await expect(page.getByRole('heading', { name: 'สวัสดี สมชาย ใจดี' })).toBeVisible();
  await expect(page.getByTestId('my-warehouses')).toContainText('WH-BKK-HQ');
  await expect(page.getByRole('link', { name: 'ผู้ใช้งาน' })).toHaveCount(0);
  await page.goto('/users');
  await expect(page.getByText('ไม่มีสิทธิ์เข้าถึง')).toBeVisible();
  await page.goto('/repairs');
  await expect(page.getByText('ไม่มีสิทธิ์เข้าถึง')).toBeVisible();
  await page.goto('/assets');
  await expect(page.getByText('ทรัพย์สินที่คุณถือครองอยู่')).toBeVisible();
});

test('language switch to English is saved to the profile', async ({ page }) => {
  await login(page, 'viewer@example.com');
  await expect(page.getByRole('heading', { name: /สวัสดี/ })).toBeVisible();
  await page.getByRole('button', { name: /English/ }).click();
  await expect(page.getByRole('heading', { name: 'Hello, Vichai Audit' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Hello, Vichai Audit' })).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});
