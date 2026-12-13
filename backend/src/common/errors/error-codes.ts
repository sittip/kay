// File: backend/src/common/errors/error-codes.ts
// Every API error code with its HTTP status and user-facing messages (th / en).
// Placeholders like {field} are filled from AppException params.
import type { Locale } from '../i18n/locale';

interface ErrorDefinition {
  status: number;
  th: string;
  en: string;
}

export const ERROR_DEFINITIONS = {
  VALIDATION_ERROR: { status: 400, th: 'ข้อมูลไม่ถูกต้อง', en: 'Invalid request data' },
  MALFORMED_REQUEST: { status: 400, th: 'รูปแบบคำขอไม่ถูกต้อง', en: 'Malformed request' },
  UNAUTHENTICATED: { status: 401, th: 'กรุณาเข้าสู่ระบบ', en: 'Authentication required' },
  TOKEN_EXPIRED: { status: 401, th: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่', en: 'Session expired, please sign in again' },
  USER_NOT_PROVISIONED: {
    status: 403,
    th: 'บัญชีนี้ยังไม่ได้รับสิทธิ์ใช้งานระบบ กรุณาติดต่อผู้ดูแลระบบ',
    en: 'This account has not been granted access. Please contact an administrator',
  },
  USER_INACTIVE: { status: 403, th: 'บัญชีผู้ใช้ถูกปิดการใช้งาน', en: 'This user account is disabled' },
  FORBIDDEN: { status: 403, th: 'คุณไม่มีสิทธิ์ทำรายการนี้', en: 'You do not have permission to perform this action' },
  WAREHOUSE_ACCESS_DENIED: { status: 403, th: 'คุณไม่มีสิทธิ์ในคลังสินค้านี้', en: 'You do not have access to this warehouse' },
  NOT_FOUND: { status: 404, th: 'ไม่พบข้อมูล', en: 'Resource not found' },
  ROUTE_NOT_FOUND: { status: 404, th: 'ไม่พบ API ที่เรียก', en: 'Route not found' },
  DUPLICATE_VALUE: { status: 409, th: 'ข้อมูลซ้ำกับที่มีอยู่แล้ว', en: 'A record with the same value already exists' },
  DUPLICATE_EMAIL: { status: 409, th: 'อีเมลนี้ถูกใช้แล้ว', en: 'This e-mail address is already in use' },
  DUPLICATE_EMPLOYEE_CODE: { status: 409, th: 'รหัสพนักงานนี้ถูกใช้แล้ว', en: 'This employee code is already in use' },
  DUPLICATE_CODE: { status: 409, th: 'รหัสนี้ถูกใช้แล้ว', en: 'This code is already in use' },
  DUPLICATE_SKU: { status: 409, th: 'รหัสสินค้า (SKU) นี้ถูกใช้แล้ว', en: 'This SKU is already in use' },
  DUPLICATE_BARCODE: { status: 409, th: 'บาร์โค้ดนี้ถูกใช้แล้ว', en: 'This barcode is already in use' },
  CATEGORY_CYCLE: {
    status: 409,
    th: 'ไม่สามารถย้ายหมวดหมู่ไปอยู่ใต้หมวดหมู่ย่อยของตนเองได้',
    en: 'A category cannot be moved under its own sub-category',
  },
  CATEGORY_ITEM_TYPE_MISMATCH: {
    status: 409,
    th: 'หมวดหมู่ย่อยต้องเป็นกลุ่มสินค้าเดียวกับหมวดหมู่แม่',
    en: 'A sub-category must have the same item type as its parent',
  },
  DEPARTMENT_CYCLE: {
    status: 409,
    th: 'ไม่สามารถย้ายแผนกไปอยู่ใต้แผนกย่อยของตนเองได้',
    en: 'A department cannot be moved under its own sub-department',
  },
  IN_USE: {
    status: 409,
    th: 'ข้อมูลนี้ยังถูกใช้งานอยู่ จึงปิดการใช้งานไม่ได้',
    en: 'This record is still in use and cannot be deactivated',
  },
  PRODUCT_FIELD_LOCKED: {
    status: 409,
    th: 'สินค้านี้มีความเคลื่อนไหวแล้ว จึงเปลี่ยน {field} ไม่ได้',
    en: 'The product already has stock movements, so {field} cannot be changed',
  },
  PRODUCT_HAS_STOCK: {
    status: 409,
    th: 'สินค้านี้ยังมียอดคงเหลือ จึงปิดการใช้งานไม่ได้',
    en: 'The product still has stock on hand and cannot be deactivated',
  },
  WAREHOUSE_HAS_STOCK: {
    status: 409,
    th: 'คลังนี้ยังมีสินค้าหรือทรัพย์สินคงเหลือ จึงปิดการใช้งานไม่ได้',
    en: 'The warehouse still holds stock or assets and cannot be deactivated',
  },
  LOCATION_HAS_STOCK: {
    status: 409,
    th: 'ตำแหน่งนี้ (หรือตำแหน่งย่อย) ยังมีสินค้าหรือทรัพย์สินอยู่ จึงปิดการใช้งานไม่ได้',
    en: 'The location (or one below it) still holds stock or assets and cannot be deactivated',
  },
  WAREHOUSE_INACTIVE: { status: 409, th: 'คลังนี้ถูกปิดการใช้งาน', en: 'The warehouse is inactive' },
  LOCATION_INACTIVE: { status: 409, th: 'ตำแหน่งจัดเก็บนี้ถูกปิดการใช้งาน', en: 'The storage location is inactive' },
  LOCATION_PARENT_INACTIVE: {
    status: 409,
    th: 'ตำแหน่งแม่ถูกปิดการใช้งาน กรุณาเปิดใช้งานตำแหน่งแม่ก่อน',
    en: 'The parent location is inactive; activate it first',
  },
  LOCATION_STRUCTURE_LOCKED: {
    status: 409,
    th: 'ย้ายตำแหน่งจัดเก็บไปอยู่ใต้ตำแหน่งอื่นไม่ได้',
    en: 'A storage location cannot be moved to another parent',
  },
  LOCATION_LEVEL_FULL: {
    status: 422,
    th: 'ช่องจัดเก็บ (Slot) เป็นระดับล่างสุด สร้างตำแหน่งย่อยไม่ได้',
    en: 'A slot is the lowest level and cannot have sub-locations',
  },
  WAREHOUSE_CODE_LOCKED: {
    status: 409,
    th: 'รหัสคลังเปลี่ยนไม่ได้ เพราะใช้ใน QR Code ของตำแหน่งจัดเก็บ',
    en: 'The warehouse code cannot change because location QR codes contain it',
  },
  LOCATION_BULK_TOO_LARGE: {
    status: 422,
    th: 'สร้างได้ครั้งละไม่เกิน {max} ตำแหน่ง (ขอ {count})',
    en: 'At most {max} locations can be created at once ({count} requested)',
  },
  INACTIVE_REFERENCE: {
    status: 422,
    th: '{field} ที่เลือกถูกปิดการใช้งานแล้ว',
    en: 'The selected {field} is inactive',
  },
  IMPORT_INVALID: {
    status: 422,
    th: 'ไฟล์นำเข้ามีข้อผิดพลาด {count} รายการ ไม่มีการบันทึกข้อมูลใด ๆ',
    en: 'The import file has {count} error(s); nothing was saved',
  },
  INVALID_FILE: { status: 400, th: 'ไฟล์ไม่ถูกต้องหรือไม่รองรับ', en: 'The file is invalid or not supported' },
  STORAGE_ERROR: { status: 502, th: 'ติดต่อระบบจัดเก็บไฟล์ไม่สำเร็จ', en: 'The file storage service failed' },
  REFERENCE_CONSTRAINT: {
    status: 409,
    th: 'ข้อมูลอ้างอิงไม่ถูกต้อง หรือยังถูกใช้งานอยู่',
    en: 'A referenced record is missing or still in use',
  },
  INVALID_STATE: { status: 409, th: 'ไม่สามารถทำรายการได้ในสถานะปัจจุบัน', en: 'The operation is not allowed in the current state' },
  BUSINESS_RULE_VIOLATION: { status: 422, th: 'ขัดกับกฎของระบบ', en: 'Business rule violated' },
  INSUFFICIENT_STOCK: { status: 409, th: 'ยอดคงเหลือไม่พอ', en: 'Insufficient stock' },
  IDEMPOTENCY_KEY_REUSED: {
    status: 409,
    th: 'Idempotency-Key นี้ถูกใช้กับคำขออื่นแล้ว กรุณาสร้างเอกสารใหม่',
    en: 'This Idempotency-Key was already used for a different request',
  },
  ASSET_NOT_AVAILABLE: {
    status: 409,
    th: 'ทรัพย์สินนี้ไม่พร้อมเบิก (ไม่ได้อยู่ในคลังนี้หรือถูกเบิกไปแล้ว)',
    en: 'The asset is not available for issue (not in this warehouse or already issued)',
  },
  ASSET_USED_IN_REPAIR: {
    status: 409,
    th: 'ทรัพย์สินนี้ถูกใช้เป็นอะไหล่ในงานซ่อม {repairNo} — คืนอะไหล่หรือยกเลิกเอกสารเบิกก่อน',
    en: 'This asset was used as a spare part in repair {repairNo}: return the part or reverse the issue first',
  },
  DUPLICATE_SERIAL: { status: 409, th: 'Serial Number นี้มีอยู่ในระบบแล้ว', en: 'This serial number already exists' },
  SLOT_CAPACITY_EXCEEDED: {
    status: 409,
    th: 'ตำแหน่งจัดเก็บมีพื้นที่ไม่พอ (ความจุ {capacity})',
    en: 'The storage slot does not have enough capacity ({capacity})',
  },
  DOCUMENT_DATE_OUT_OF_RANGE: {
    status: 422,
    th: 'วันที่เอกสารต้องไม่เกินวันนี้และย้อนหลังได้ไม่เกิน {days} วัน',
    en: 'The document date cannot be in the future or more than {days} day(s) in the past',
  },
  INVALID_ASSET_TRANSITION: {
    status: 409,
    th: 'สถานะปัจจุบันของทรัพย์สินไม่อนุญาตให้ทำรายการนี้',
    en: 'The current asset status does not allow this operation',
  },
  REPAIR_INVALID_STATUS: {
    status: 409,
    th: 'สถานะใบแจ้งซ่อมปัจจุบันไม่อนุญาตให้ทำรายการนี้',
    en: 'The current repair request status does not allow this operation',
  },
  REPAIR_ALREADY_OPEN: { status: 409, th: 'อุปกรณ์นี้มีใบแจ้งซ่อมที่ยังดำเนินการอยู่แล้ว', en: 'This asset already has an active repair request' },
  ASSET_IN_REPAIR: {
    status: 409,
    th: 'อุปกรณ์นี้อยู่ระหว่างซ่อม ทำรายการได้เฉพาะผู้มีสิทธิ์กรณีพิเศษพร้อมระบุเหตุผล',
    en: 'The asset is in repair; only an authorised override with a reason may move it',
  },
  ALREADY_REVERSED: { status: 409, th: 'เอกสารนี้ถูกยกเลิกด้วย Reversal ไปแล้ว', en: 'This document has already been reversed' },
  REVERSAL_NOT_ALLOWED: {
    status: 409,
    th: 'เอกสารนี้ยกเลิกด้วย Reversal ไม่ได้ (ดูเหตุผลในรายละเอียด)',
    en: 'This document cannot be reversed (see details for the reason)',
  },
  RETURN_EXCEEDS_ISSUED: {
    status: 409,
    th: 'จำนวนคืนเกินจำนวนที่เบิกไปและยังไม่ได้คืน',
    en: 'The returned quantity exceeds what was issued and not yet returned',
  },
  ASSET_NOT_RETURNABLE: {
    status: 409,
    th: 'ทรัพย์สินนี้ไม่ได้อยู่กับผู้คืนตามรายการเบิกที่อ้างอิง',
    en: 'The asset is not held by the returning employee under the referenced issue',
  },
  BALANCE_CHANGED: {
    status: 409,
    th: 'ยอดคงเหลือเปลี่ยนไประหว่างทำรายการ กรุณาโหลดข้อมูลใหม่',
    en: 'The balance changed in the meantime. Please reload',
  },
  COUNT_SCOPE_BUSY: {
    status: 409,
    th: 'มีรอบตรวจนับที่ยังไม่ปิดในคลัง/ตำแหน่งนี้อยู่แล้ว',
    en: 'An open stock count already covers this warehouse / location',
  },
  COUNT_INVALID_STATUS: {
    status: 409,
    th: 'สถานะของรอบตรวจนับไม่อนุญาตให้ทำรายการนี้',
    en: 'The stock count status does not allow this operation',
  },
  COUNT_INCOMPLETE: { status: 409, th: 'ยังนับไม่ครบ เหลืออีก {count} รายการ', en: '{count} line(s) have not been counted yet' },
  COUNT_ITEM_NOT_IN_SCOPE: {
    status: 422,
    th: 'รายการนี้ไม่อยู่ในขอบเขตของรอบตรวจนับ',
    en: 'This item is outside the scope of the stock count',
  },
  REPORT_TOO_LARGE: {
    status: 422,
    th: 'รายงานมี {count} แถว เกินขีดจำกัด {limit} แถวสำหรับรูปแบบนี้ กรุณากรองข้อมูลเพิ่มหรือใช้การส่งออกแบบเบื้องหลัง/Excel',
    en: 'The report has {count} rows, more than the {limit}-row limit for this format. Narrow the filters or use a background export / Excel',
  },
  REPORT_JOB_NOT_READY: { status: 409, th: 'ไฟล์รายงานยังไม่พร้อมดาวน์โหลด', en: 'The report file is not ready for download' },
  SELF_SERVICE_ONLY: {
    status: 403,
    th: 'คุณเบิกได้เฉพาะในนามของตนเองเท่านั้น',
    en: 'You may only issue items to yourself',
  },
  SELF_SERVICE_DISABLED: {
    status: 403,
    th: 'ระบบปิดการเบิกด้วยตนเองของพนักงาน',
    en: 'Employee self-service issuing is disabled',
  },
  CANNOT_MODIFY_SELF: {
    status: 409,
    th: 'ไม่สามารถเปลี่ยนบทบาทหรือปิดการใช้งานบัญชีของตนเองได้',
    en: 'You cannot change your own role or disable your own account',
  },
  LAST_SUPER_ADMIN: {
    status: 409,
    th: 'ต้องมี Super Admin ที่ใช้งานอยู่อย่างน้อย 1 คน',
    en: 'At least one active Super Admin is required',
  },
  SUPER_ADMIN_PERMISSIONS_LOCKED: {
    status: 409,
    th: 'สิทธิ์ของ Super Admin แก้ไขไม่ได้',
    en: 'Super Admin permissions cannot be changed',
  },
  SYSTEM_ROLE_NAME_LOCKED: { status: 409, th: 'ชื่อของบทบาทระบบแก้ไขไม่ได้', en: 'System role names cannot be changed' },
  SYSTEM_ROLE_LOCKED: {
    status: 409,
    th: 'บทบาทระบบลบหรือเปลี่ยนขอบเขตคลังไม่ได้',
    en: 'System roles cannot be deleted and their warehouse scope cannot be changed',
  },
  REPAIR_NOT_ENABLED: {
    status: 422,
    th: 'อุปกรณ์นี้ไม่ได้เปิดใช้งานการแจ้งซ่อม (ต้องเป็นอุปกรณ์อิเล็กทรอนิกส์ที่เปิด Repair)',
    en: 'This asset is not enabled for repair (only repair-enabled electronic equipment can be repaired)',
  },
  REPAIR_ENABLED_NOT_ALLOWED: {
    status: 422,
    th: 'เปิดการแจ้งซ่อมได้เฉพาะสินค้าแบบ Serial ประเภทอุปกรณ์ IT หรืออุปกรณ์อิเล็กทรอนิกส์',
    en: 'Repair can only be enabled for serialized IT or electronic equipment',
  },
  LOT_NOT_FOUND: { status: 422, th: 'ไม่พบ Lot ที่เลือก', en: 'Lot not found' },
  LOT_PRODUCT_MISMATCH: { status: 422, th: 'Lot ที่เลือกไม่ใช่ Lot ของสินค้านี้', en: 'The lot belongs to another product' },
  LOT_ASSET_MISMATCH: { status: 422, th: 'อุปกรณ์รายชิ้นต้องเคลื่อนไหวพร้อม Lot ของตัวเองเท่านั้น', en: 'A serialized item always moves with its own lot' },
  INSUFFICIENT_LOT_STOCK: { status: 409, th: 'ยอดคงเหลือใน Lot นี้ไม่พอ', en: 'Insufficient stock in this lot' },
  LOT_REQUIRED: { status: 409, th: 'ต้องระบุ Lot (ไม่มี Lot เดียวที่มีจำนวนพอ)', en: 'A lot must be chosen: no single lot holds the quantity' },
  LOT_NO_TAKEN: { status: 409, th: 'เลข Lot นี้มีอยู่แล้วสำหรับสินค้านี้', en: 'This lot number already exists for the product' },
  LOT_IMMUTABLE: { status: 422, th: 'สินค้า คลัง เลข Lot และใบรับของ Lot แก้ไขไม่ได้', en: "A lot's product, warehouse, number and receipt cannot be changed" },
  LOT_BALANCE_MISMATCH: { status: 500, th: 'ยอดคงเหลือตาม Lot ไม่ตรงกับยอดคงเหลือ', en: 'Lot balances do not match the stock balance' },
  SETTING_READ_ONLY: { status: 422, th: 'ค่าตั้งนี้แก้ไขผ่านหน้าจอไม่ได้', en: 'This setting cannot be changed through the API' },
  ROLE_CODE_TAKEN: { status: 409, th: 'รหัสบทบาทนี้มีอยู่แล้ว', en: 'A role with this code already exists' },
  ROLE_IN_USE: { status: 409, th: 'ยังมีผู้ใช้งานที่ใช้บทบาทนี้ จึงลบไม่ได้', en: 'The role is still assigned to users and cannot be deleted' },
  EMAIL_LINKED: {
    status: 409,
    th: 'บัญชีนี้ผูกกับระบบล็อกอินแล้ว จึงเปลี่ยนอีเมลไม่ได้',
    en: 'The account is linked to a login, so its e-mail cannot be changed',
  },
  ALREADY_LINKED: { status: 409, th: 'บัญชีนี้ผูกกับระบบล็อกอินแล้ว', en: 'The account is already linked to a login' },
  EMAIL_REQUIRED: { status: 400, th: 'ต้องระบุอีเมลเพื่อส่งคำเชิญ', en: 'An e-mail address is required to send an invitation' },
  PRECONDITION_FAILED: {
    status: 412,
    th: 'ข้อมูลถูกแก้ไขโดยผู้อื่นแล้ว กรุณาโหลดใหม่',
    en: 'The record was changed by someone else. Please reload',
  },
  PAYLOAD_TOO_LARGE: { status: 413, th: 'ข้อมูลมีขนาดใหญ่เกินไป', en: 'Payload too large' },
  TOO_MANY_REQUESTS: { status: 429, th: 'มีการเรียกใช้งานถี่เกินไป กรุณาลองใหม่ภายหลัง', en: 'Too many requests, please try again later' },
  INVITE_FAILED: { status: 502, th: 'ส่งคำเชิญไม่สำเร็จ', en: 'Failed to send the invitation' },
  SUPABASE_NOT_CONFIGURED: {
    status: 503,
    th: 'ยังไม่ได้ตั้งค่าการเชื่อมต่อ Supabase',
    en: 'Supabase is not configured',
  },
  SERVICE_BUSY: { status: 503, th: 'ระบบกำลังทำงานหนัก กรุณาลองใหม่อีกครั้ง', en: 'The service is busy, please retry' },
  INTERNAL_ERROR: { status: 500, th: 'เกิดข้อผิดพลาดภายในระบบ', en: 'Internal server error' },
} as const satisfies Record<string, ErrorDefinition>;

export type ErrorCode = keyof typeof ERROR_DEFINITIONS;

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(ERROR_DEFINITIONS, value);
}

export function errorMessage(code: ErrorCode, locale: Locale, params: Record<string, string | number> = {}): string {
  const template = ERROR_DEFINITIONS[code][locale];
  return template.replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? `{${key}}`));
}
