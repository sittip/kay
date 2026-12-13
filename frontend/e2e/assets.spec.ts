// Asset register and Repair Management: report → receive → diagnose → start → spare parts issued from
// stock (lot FIFO) and the unused one returned → log → complete (unrepairable) → close, then retire (ADJUSTMENT document) and dispose; QR labels; the employee's own
// assets and their own repair request — real API and database.
import { expect, type Locator, type Page, test } from '@playwright/test';
import { E2E } from './config';
import { goTo, menuLink } from './nav';
import { mockSupabaseAuth } from './supabase-mock';

async function login(page: Page, email: string) {
  await mockSupabaseAuth(page);
  await page.goto('/login');
  await page.getByLabel('อีเมล').fill(email);
  await page.getByLabel('รหัสผ่าน').fill(E2E.password);
  await page.getByRole('button', { name: 'เข้าสู่ระบบ' }).click();
  await expect(page.getByTestId('current-user-name')).toBeVisible();
}

async function choose(select: Locator, pattern: RegExp) {
  await expect(select.locator('option', { hasText: pattern }).first()).toBeAttached();
  const value = await select
    .locator('option')
    .evaluateAll((options, source) => options.find((o) => new RegExp(source).test(o.textContent ?? ''))?.getAttribute('value') ?? '', pattern.source);
  await select.selectOption(value);
}

async function openAsset(page: Page, serial: string) {
  await goTo(page, 'จัดการครุภัณฑ์');
  await expect(page.getByRole('heading', { name: 'ทรัพย์สิน', exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'ค้นหา' }).fill(serial);
  const table = page.getByRole('table', { name: 'ทรัพย์สิน' });
  await expect(table.getByRole('row')).toHaveCount(2); // header + 1
  await table.getByRole('link', { name: /^AST-\d{6}$/ }).click();
  await expect(page).toHaveURL(/\/assets\/[0-9a-f-]{36}$/);
}

test('asset lifecycle: repair request workflow, retire with an adjustment document, dispose, QR label', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await openAsset(page, 'UPS1K-0002');
  const code = (await page.locator('h1 .font-mono').textContent())!.trim();
  await expect(page.getByText('พร้อมใช้งาน', { exact: true }).first()).toBeVisible();
  await expect(page.getByTestId('timeline-entry').first()).toContainText('รับเข้าคลัง');

  // Report a repair from the asset page: client validation first, then the API.
  await page.getByRole('link', { name: 'แจ้งซ่อม', exact: true }).click();
  await expect(page).toHaveURL(/\/repairs\/new\?assetId=/);
  await expect(page.getByTestId('repair-asset-card')).toContainText(code);
  await page.getByRole('button', { name: 'ส่งใบแจ้งซ่อม' }).click();
  await expect(page.getByText('ต้องมีอย่างน้อย 3 ตัวอักษร')).toBeVisible();
  await page.getByLabel(/ประเภทปัญหา/).selectOption('POWER_FAILURE');
  await page.getByLabel(/ความเร่งด่วน/).selectOption('HIGH');
  await page.getByLabel(/อาการเสีย/).fill('แบตเตอรี่เสื่อม สำรองไฟไม่ได้');
  await page.getByRole('button', { name: 'ส่งใบแจ้งซ่อม' }).click();
  await expect(page).toHaveURL(/\/repairs\/[0-9a-f-]{36}$/);
  await expect(page.locator('h1')).toContainText(/REP-\d{4}-\d{6}/);
  await expect(page.locator('h1')).toContainText('ใหม่');
  await expect(page.locator('h1')).toContainText('ด่วน');

  // Workflow: receive and hand it to the technician, then start with an external shop.
  await page.getByRole('button', { name: 'รับเรื่อง', exact: true }).click();
  const receive = page.getByRole('dialog', { name: /^รับเรื่อง · REP-/ });
  const technician = receive.getByLabel('ช่างผู้รับผิดชอบ');
  await expect(technician.locator('option', { hasText: 'Chatchai Fix' })).toHaveCount(1);
  await technician.selectOption((await technician.locator('option', { hasText: 'Chatchai Fix' }).getAttribute('value'))!);
  await receive.getByRole('button', { name: 'รับเรื่อง' }).click();
  await expect(receive).toBeHidden();
  await expect(page.locator('h1')).toContainText('รับเรื่องแล้ว');

  await page.getByRole('button', { name: 'ตรวจสอบอาการ', exact: true }).click();
  const diagnose = page.getByRole('dialog', { name: /^ตรวจสอบอาการ · REP-/ });
  await diagnose.getByLabel('หมายเหตุ').fill('วัดแรงดันแบตเตอรี่ต่ำ');
  await diagnose.getByRole('button', { name: 'ตรวจสอบอาการ' }).click();
  await expect(diagnose).toBeHidden();
  await expect(page.locator('h1')).toContainText('กำลังตรวจสอบ');

  await page.getByRole('button', { name: 'เริ่มซ่อม', exact: true }).click();
  const start = page.getByRole('dialog', { name: /^เริ่มซ่อม · REP-/ });
  await start.getByLabel('ร้าน/ศูนย์ซ่อมภายนอก').fill('ศูนย์ UPS พระราม 9');
  await start.getByRole('button', { name: 'เริ่มซ่อม' }).click();
  await expect(start).toBeHidden();
  await expect(page.locator('h1')).toContainText('กำลังดำเนินการ');

  // Spare parts (business rule 12): a real STOCK_OUT from a slot, oldest lot first, no price.
  await expect(page.getByText('ยังไม่มีการเบิกอะไหล่')).toBeVisible();
  await page.getByRole('button', { name: 'เบิกอะไหล่', exact: true }).click();
  const issueParts = page.getByRole('dialog', { name: /^เบิกอะไหล่ · REP-/ });
  await expect(issueParts.getByLabel('คลัง')).toHaveValue(/.+/); // the repair's warehouse
  await issueParts.getByRole('button', { name: 'เบิกอะไหล่' }).click();
  await expect(issueParts.getByText('เลือกสินค้า')).toBeVisible(); // client validation first
  const partLine = issueParts.getByTestId('part-line-0');
  await partLine.getByLabel('สินค้ารายการที่ 1').fill('SP-RAM-16G');
  await page.getByRole('option').filter({ hasText: 'SP-RAM-16G' }).first().getByRole('button').click();
  await expect(partLine.getByText('SP-RAM-16G')).toBeVisible();
  await choose(partLine.getByLabel('เบิกจากตำแหน่ง'), /^B-01-02-02/);
  await expect(partLine.getByLabel('Lot', { exact: true })).toBeVisible();
  await partLine.getByLabel(/^จำนวน/).fill('2');
  await issueParts.getByRole('button', { name: 'เบิกอะไหล่' }).click();
  await expect(issueParts).toBeHidden();
  const partRows = page.getByTestId('repair-part');
  await expect(partRows).toHaveCount(1);
  await expect(partRows.first()).toContainText('SP-RAM-16G');
  await expect(partRows.first()).toContainText(/OUT-\d{4}-\d{6}/);
  await expect(partRows.first().locator('td').last()).toHaveText('2');

  // One module was not needed: it goes back to the same slot and lot.
  await page.getByRole('button', { name: 'คืนอะไหล่ที่ไม่ได้ใช้', exact: true }).click();
  const returnParts = page.getByRole('dialog', { name: /^คืนอะไหล่ที่ไม่ได้ใช้ · REP-/ });
  const returnRow = returnParts.getByTestId('return-part').first();
  await returnRow.getByLabel('จำนวนที่คืน').fill('3');
  await returnParts.getByRole('button', { name: 'คืนอะไหล่ที่ไม่ได้ใช้' }).click();
  await expect(returnRow.getByText('คืนได้ไม่เกิน 2')).toBeVisible();
  await returnRow.getByLabel('จำนวนที่คืน').fill('1');
  await returnParts.getByRole('button', { name: 'คืนอะไหล่ที่ไม่ได้ใช้' }).click();
  await expect(returnParts).toBeHidden();
  await expect(partRows.first().locator('td').last()).toHaveText('1');
  await expect(page.getByRole('link', { name: /^RTN-\d{4}-\d{6}$/ })).toBeVisible();

  // A repair log records the work only (parts come from stock above).
  await page.getByRole('button', { name: 'เพิ่มบันทึก' }).click();
  const logForm = page.getByRole('form', { name: 'เพิ่มบันทึก' });
  await expect(logForm.getByRole('button', { name: 'เพิ่มอะไหล่' })).toHaveCount(0);
  await logForm.getByLabel('สิ่งที่ตรวจพบ').fill('บอร์ดชาร์จไหม้');
  await logForm.getByRole('button', { name: 'บันทึก' }).click();
  await expect(page.getByTestId('repair-log').first()).toContainText('บอร์ดชาร์จไหม้');

  // Not repairable (status UNREPAIRABLE): the asset goes back on the shelf as broken.
  await page.getByRole('button', { name: 'ซ่อมเสร็จ', exact: true }).click();
  const complete = page.getByRole('dialog', { name: /^ซ่อมเสร็จ · REP-/ });
  await complete.getByLabel(/ผลการซ่อม/).first().selectOption('NOT_REPAIRED');
  await complete.getByLabel(/รายละเอียดผลการซ่อม/).fill('บอร์ดชาร์จไหม้ ไม่คุ้มซ่อม');
  await complete.getByRole('button', { name: 'ซ่อมเสร็จ' }).click();
  await expect(complete).toBeHidden();
  await expect(page.locator('h1')).toContainText('ซ่อมไม่ได้');
  await expect(page.getByRole('button', { name: 'เบิกอะไหล่', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'ปิดงาน', exact: true }).click();
  const closeDialog = page.getByRole('dialog', { name: /^ปิดงาน · REP-/ });
  await expect(closeDialog).toContainText('ทรัพย์สินจะกลับเป็น "ชำรุด"');
  await closeDialog.getByRole('button', { name: 'ปิดงาน' }).click();
  await expect(closeDialog).toBeHidden();
  await expect(page.locator('h1')).toContainText('ปิดงาน');
  await expect(page.getByTestId('repair-status-entry')).toHaveCount(6);

  // Back to the asset: on the shelf, broken, so DAMAGED (cannot be issued); retire it (ADJUSTMENT OUT) then dispose without stock.
  await page.getByRole('link', { name: code }).click();
  await expect(page.locator('h1')).toContainText('เสีย/ใช้งานไม่ได้');
  await expect(page.locator('h1')).toContainText('ชำรุด');
  await expect(page.getByText('ทรัพย์สินชำรุด — เบิกจ่ายไม่ได้')).toBeVisible();
  await page.getByRole('tab', { name: 'การซ่อม' }).click();
  await expect(page.getByText('บอร์ดชาร์จไหม้ ไม่คุ้มซ่อม').first()).toBeVisible();
  await page.getByRole('button', { name: 'ปลดระวาง' }).click();
  const retire = page.getByRole('dialog', { name: 'ปลดระวาง' });
  await retire.getByLabel(/เหตุผลการปลดระวาง/).selectOption('UNREPAIRABLE');
  await retire.getByLabel(/^เหตุผล/).last().fill('ซ่อมไม่คุ้ม รอจำหน่าย');
  await retire.getByRole('button', { name: 'ปลดระวาง' }).click();
  await expect(retire).toBeHidden();
  await expect(page.locator('h1')).toContainText('ปลดระวาง');
  await expect(page.getByRole('link', { name: 'แจ้งซ่อม', exact: true })).toBeHidden();

  await page.getByRole('button', { name: 'จำหน่ายออก' }).click();
  const dispose = page.getByRole('dialog', { name: 'จำหน่ายออก' });
  await dispose.getByLabel(/วิธีจำหน่าย/).selectOption('SOLD');
  await dispose.getByLabel(/เหตุผล/).fill('ขายซากให้ผู้รับซื้อ');
  await dispose.getByLabel(/พิมพ์รหัส/).fill('AST-WRONG');
  await dispose.getByRole('button', { name: 'ยืนยันจำหน่าย' }).click();
  await expect(dispose.getByText('รหัสไม่ตรงกับทรัพย์สินนี้')).toBeVisible();
  await dispose.getByLabel(/พิมพ์รหัส/).fill(code.toLowerCase());
  await dispose.getByRole('button', { name: 'ยืนยันจำหน่าย' }).click();
  await expect(dispose).toBeHidden();
  await expect(page.getByText('ทรัพย์สินนี้ถูกจำหน่ายแล้ว')).toBeVisible();

  // The retirement posted a normal adjustment document (linked from the timeline).
  await page.getByRole('tab', { name: 'ประวัติ' }).click();
  await expect(page.getByTestId('timeline-entry').nth(1)).toContainText('ปลดระวาง');
  await page.getByRole('link', { name: /^ADJ-\d{4}-\d{6}$/ }).first().click();
  await expect(page).toHaveURL(/\/stock-transactions\/[0-9a-f-]{36}$/);
  await expect(page.getByText('ปรับปรุงยอด').first()).toBeVisible();
  await expect(page.getByRole('link', { name: code })).toBeVisible();

  // Back to the asset: print its QR label.
  await page.getByRole('link', { name: code }).click();
  const popupPromise = page.waitForEvent('popup');
  await page.getByRole('link', { name: 'พิมพ์ป้าย QR' }).click();
  const popup = await popupPromise;
  await expect(popup.getByTestId('asset-label')).toHaveCount(1);
  await expect(popup.getByTestId('asset-label')).toContainText(code);
  await expect(popup.getByTestId('asset-label')).toContainText('SN UPS1K-0002');
});

test('employee sees only the assets they hold', async ({ page }) => {
  await login(page, 'somchai@example.com');
  await goTo(page, 'จัดการครุภัณฑ์');
  await expect(page.getByText('ทรัพย์สินที่คุณถือครองอยู่')).toBeVisible();
  await expect(await menuLink(page, 'งานแจ้งซ่อม')).toHaveCount(1);
  const rows = page.getByRole('table', { name: 'ทรัพย์สิน' }).getByRole('row');
  await expect(rows.filter({ hasText: 'DL5440-0001' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'P2425H-0001' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'UPS1K-' })).toHaveCount(0);

  await rows.filter({ hasText: 'DL5440-0001' }).getByRole('link', { name: /^AST-/ }).click();
  await expect(page.getByText('ใช้งานอยู่', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'แก้ไข' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'ปลดระวาง' })).toBeHidden();

  // They report their own device, then cancel while it is still new: it stays with them.
  await page.getByRole('link', { name: 'แจ้งซ่อม', exact: true }).click();
  await page.getByLabel(/อาการเสีย/).fill('จอกะพริบเป็นระยะ');
  await page.getByLabel(/ประเภทปัญหา/).selectOption('DISPLAY_PROBLEM');
  await page.getByRole('button', { name: 'ส่งใบแจ้งซ่อม' }).click();
  await expect(page).toHaveURL(/\/repairs\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('button', { name: 'รับเรื่อง', exact: true })).toBeHidden();
  await page.getByRole('button', { name: 'ยกเลิกใบแจ้งซ่อม' }).click();
  const cancel = page.getByRole('dialog', { name: /^ยกเลิกใบแจ้งซ่อม · REP-/ });
  await cancel.getByLabel(/เหตุผลที่ยกเลิก/).fill('รีสตาร์ทแล้วหาย');
  await cancel.getByRole('button', { name: 'ยกเลิกใบแจ้งซ่อม' }).click();
  await expect(cancel).toBeHidden();
  await expect(page.locator('h1')).toContainText('ยกเลิก');
  await expect(page.getByText('ใช้งานอยู่', { exact: true }).first()).toBeVisible();
});

test('scanning: an asset QR or serial number opens the asset', async ({ page }) => {
  await login(page, 'staff.bkk@example.com');
  await goTo(page, 'จัดการครุภัณฑ์');
  await page.getByRole('button', { name: 'สแกน' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('หรือพิมพ์ / ใช้เครื่องสแกน').fill('LNT14-0002');
  await dialog.getByRole('button', { name: 'ค้นหา' }).click();
  await expect(page).toHaveURL(/\/assets\/[0-9a-f-]{36}$/);
  const code = (await page.locator('h1 .font-mono').textContent())!.trim();
  await expect(page.getByText('SN LNT14-0002')).toBeVisible();

  await page.goto('/assets');
  await page.getByRole('button', { name: 'สแกน' }).click();
  await dialog.getByLabel('หรือพิมพ์ / ใช้เครื่องสแกน').fill(`ast:${code.toLowerCase()}`);
  await dialog.getByRole('button', { name: 'ค้นหา' }).click();
  await expect(page.locator('h1 .font-mono')).toHaveText(code);
});

test('damaged asset: a broken condition makes it "ชำรุด" (not issuable); inspected as usable it is available again', async ({ page }) => {
  await login(page, 'inventory.admin@example.com');
  await openAsset(page, 'UPS1K-0003');
  await expect(page.locator('h1')).toContainText('พร้อมใช้งาน');

  await page.getByRole('button', { name: 'แก้ไข' }).click();
  const edit = page.getByRole('dialog', { name: 'แก้ไขข้อมูลทรัพย์สิน' });
  await edit.getByLabel('สภาพ').selectOption('BROKEN');
  await edit.getByRole('button', { name: 'บันทึก' }).click();
  await expect(edit).toBeHidden();
  await expect(page.locator('h1')).toContainText('ชำรุด');
  await expect(page.getByText('ทรัพย์สินชำรุด — เบิกจ่ายไม่ได้')).toBeVisible();
  await expect(page.getByRole('link', { name: 'แจ้งซ่อม', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'ปลดระวาง' })).toBeVisible();

  // The "ชำรุด" tile of the asset list filters to it.
  await goTo(page, 'จัดการครุภัณฑ์');
  await page.getByRole('button', { name: /^ชำรุด/ }).click();
  await expect(page).toHaveURL(/status=DAMAGED/);
  const table = page.getByRole('table', { name: 'ทรัพย์สิน' });
  await expect(table.getByRole('row').filter({ hasText: 'UPS1K-0003' })).toHaveCount(1);
  await table.getByRole('row').filter({ hasText: 'UPS1K-0003' }).getByRole('link', { name: /^AST-/ }).click();

  // Inspected and working: back to "พร้อมใช้งาน" with a status change in the history.
  await page.getByRole('button', { name: 'แก้ไข' }).click();
  await edit.getByLabel('สภาพ').selectOption('GOOD');
  await edit.getByRole('button', { name: 'บันทึก' }).click();
  await expect(edit).toBeHidden();
  await expect(page.locator('h1')).toContainText('พร้อมใช้งาน');
  await expect(page.getByText('ทรัพย์สินชำรุด — เบิกจ่ายไม่ได้')).toBeHidden();
  await page.getByRole('tab', { name: 'ประวัติ' }).click();
  await expect(page.getByTestId('timeline-entry').first()).toContainText('พร้อมใช้งาน');
});
