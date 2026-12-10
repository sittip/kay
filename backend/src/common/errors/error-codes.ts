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
  REFERENCE_CONSTRAINT: {
    status: 409,
    th: 'ข้อมูลอ้างอิงไม่ถูกต้อง หรือยังถูกใช้งานอยู่',
    en: 'A referenced record is missing or still in use',
  },
  INVALID_STATE: { status: 409, th: 'ไม่สามารถทำรายการได้ในสถานะปัจจุบัน', en: 'The operation is not allowed in the current state' },
  BUSINESS_RULE_VIOLATION: { status: 422, th: 'ขัดกับกฎของระบบ', en: 'Business rule violated' },
  INSUFFICIENT_STOCK: { status: 409, th: 'ยอดคงเหลือไม่พอ', en: 'Insufficient stock' },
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
