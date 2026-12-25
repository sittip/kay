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
const dateFormat = new Intl.DateTimeFormat("th-TH-u-ca-gregory-nu-latn", {
  weekday: "short", day: "numeric", month: "short", year: "numeric",
});

export function formatDate(text) {
  const [year, month, day] = text.split("-").map(Number);
  return dateFormat.format(new Date(year, month - 1, day));
}
