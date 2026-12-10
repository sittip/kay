// File: backend/src/modules/stock/stock-attachments.spec.ts
import { sniffAttachmentMime } from './stock-attachments.service';

describe('sniffAttachmentMime', () => {
  it('detects files by their magic bytes, not by the claimed type', () => {
    expect(sniffAttachmentMime(Buffer.from('%PDF-1.7\n'), 'pdf')).toBe('application/pdf');
    expect(sniffAttachmentMime(Buffer.from('89504e470d0a1a0a0000', 'hex'), 'png')).toBe('image/png');
    const zip = Buffer.from('504b030414000600', 'hex');
    expect(sniffAttachmentMime(zip, 'xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(sniffAttachmentMime(zip, 'docx')).toBe('application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    expect(sniffAttachmentMime(zip, 'pdf')).toBeNull();
    expect(sniffAttachmentMime(Buffer.from('<html>'), 'pdf')).toBeNull();
  });
});
