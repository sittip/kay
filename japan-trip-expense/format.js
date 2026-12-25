// แปลงค่าเป็นข้อความที่แสดงบนหน้าจอ
// ใช้ en-US เฉพาะการจัดตัวเลข เพื่อให้ได้เลขอารบิกและจุลภาคเหมือนกันทุกเครื่อง
export function formatBaht(baht) {
  const digits = { minimumFractionDigits: 2, maximumFractionDigits: 2 };
  return `฿${baht.toLocaleString("en-US", digits)}`;
}

export function formatYen(yen) {
  return `¥${yen.toLocaleString("en-US")}`;
}

// ใช้ปี ค.ศ. ให้ตรงกับช่องเลือกวันที่ และสร้างวันที่จากเวลาเครื่องเพื่อไม่ให้วันเลื่อน
const LOCALE = "th-TH-u-ca-gregory-nu-latn";
const shortDate = { day: "numeric", month: "short", year: "numeric" };
const shortFormat = new Intl.DateTimeFormat(LOCALE, shortDate);
const weekdayFormat = new Intl.DateTimeFormat(LOCALE, { ...shortDate, weekday: "short" });

function toLocalDate(text) {
  const [year, month, day] = text.split("-").map(Number);
  return new Date(year, month - 1, day);
}

export function formatDate(text) {
  return weekdayFormat.format(toLocalDate(text));
}

export function formatDateRange(start, end) {
  return `${shortFormat.format(toLocalDate(start))} – ${shortFormat.format(toLocalDate(end))}`;
}
