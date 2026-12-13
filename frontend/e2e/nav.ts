// File: frontend/e2e/nav.ts
// V3 sidebar: 6 main menus; "Inventory management" and "Users & settings" expand to their pages.
import type { Locator, Page } from '@playwright/test';

export const MENU = {
  inventory: 'จัดการคลังสินค้า',
  settings: 'ผู้ใช้และการตั้งค่า',
} as const;

const GROUP_OF: Record<string, string> = {
  สินค้า: MENU.inventory,
  สต็อกคงเหลือ: MENU.inventory,
  'Lot สินค้า': MENU.inventory,
  รับเข้า: MENU.inventory,
  เบิกจ่าย: MENU.inventory,
  โอนย้าย: MENU.inventory,
  รับคืน: MENU.inventory,
  ปรับปรุงยอด: MENU.inventory,
  ตรวจนับ: MENU.inventory,
  เอกสารสต็อก: MENU.inventory,
  ผู้ใช้งาน: MENU.settings,
  บทบาทและสิทธิ์: MENU.settings,
  ข้อมูลหลัก: MENU.settings,
  คลังและตำแหน่งจัดเก็บ: MENU.settings,
  'บันทึกการใช้งาน (Audit Log)': MENU.settings,
  ตั้งค่าระบบ: MENU.settings,
};

export const sidebar = (page: Page): Locator => page.getByRole('navigation', { name: 'Main' });

/** Opens the group of a sidebar page (when it has one) and returns the page's link. */
export async function menuLink(page: Page, name: string): Promise<Locator> {
  const group = GROUP_OF[name];
  // The sidebar renders once the profile is loaded: wait for it before looking for a group.
  await sidebar(page).getByRole('link').first().waitFor();
  if (group) {
    const button = sidebar(page).getByRole('button', { name: group, exact: true });
    if ((await button.count()) > 0 && (await button.getAttribute('aria-expanded')) !== 'true') await button.click();
  }
  return sidebar(page).getByRole('link', { name, exact: true });
}

export async function goTo(page: Page, name: string): Promise<void> {
  await (await menuLink(page, name)).click();
}
