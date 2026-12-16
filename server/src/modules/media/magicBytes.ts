import fs from 'node:fs';
import type { MediaKind } from '@fauve/shared';

export interface DetectedMediaType {
  kind: MediaKind;
  mimeType: string;
  ext: string;
}

const OOXML_TYPES: Record<string, { mimeType: string; ext: string }> = {
  pptx: {
    mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ext: 'pptx',
  },
  docx: {
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    ext: 'docx',
  },
  xlsx: {
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ext: 'xlsx',
  },
};

const OLE2_TYPES: Record<string, { mimeType: string; ext: string }> = {
  ppt: { mimeType: 'application/vnd.ms-powerpoint', ext: 'ppt' },
  doc: { mimeType: 'application/msword', ext: 'doc' },
  xls: { mimeType: 'application/vnd.ms-excel', ext: 'xls' },
};

function getExtLower(filenameHint?: string): string {
  if (!filenameHint) return '';
  const idx = filenameHint.lastIndexOf('.');
  return idx >= 0 ? filenameHint.slice(idx + 1).toLowerCase() : '';
}

export function detectMagicMediaType(
  header: Buffer,
  filenameHint?: string
): DetectedMediaType | null {
  // JPEG: FF D8 FF
  if (header.length >= 3 && header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return { kind: 'image', mimeType: 'image/jpeg', ext: 'jpg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return { kind: 'image', mimeType: 'image/png', ext: 'png' };
  }

  // MP4 ISO Base Media File Format: bytes 4..7 == 'ftyp'
  if (header.length >= 12 && header.subarray(4, 8).toString('ascii') === 'ftyp') {
    return { kind: 'mp4', mimeType: 'video/mp4', ext: 'mp4' };
  }

  // PDF: %PDF-
  if (header.length >= 5 && header.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { kind: 'document', mimeType: 'application/pdf', ext: 'pdf' };
  }

  const ext = getExtLower(filenameHint);

  // OOXML ZIP container (.pptx, .docx, .xlsx): 50 4B 03 04 (PK\x03\x04)
  if (
    header.length >= 4 &&
    header[0] === 0x50 &&
    header[1] === 0x4b &&
    header[2] === 0x03 &&
    header[3] === 0x04 &&
    Object.hasOwn(OOXML_TYPES, ext)
  ) {
    return {
      kind: 'document',
      mimeType: OOXML_TYPES[ext].mimeType,
      ext: OOXML_TYPES[ext].ext,
    };
  }

  // Legacy OLE2 Compound Document (.ppt, .doc, .xls): D0 CF 11 E0 A1 B1 1A E1
  if (
    header.length >= 8 &&
    header[0] === 0xd0 &&
    header[1] === 0xcf &&
    header[2] === 0x11 &&
    header[3] === 0xe0 &&
    header[4] === 0xa1 &&
    header[5] === 0xb1 &&
    header[6] === 0x1a &&
    header[7] === 0xe1 &&
    Object.hasOwn(OLE2_TYPES, ext)
  ) {
    return {
      kind: 'document',
      mimeType: OLE2_TYPES[ext].mimeType,
      ext: OLE2_TYPES[ext].ext,
    };
  }

  return null;
}

export async function inspectFileMagicBytes(
  filePath: string,
  filenameHint?: string
): Promise<DetectedMediaType | null> {
  const fd = await fs.promises.open(filePath, 'r');
  try {
    const stat = await fd.stat();
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fd.read(buf, 0, 16, 0);
    const detected = detectMagicMediaType(buf.subarray(0, bytesRead), filenameHint);
    if (!detected) return null;

    if (
      detected.kind === 'document' &&
      (detected.ext === 'pptx' || detected.ext === 'docx' || detected.ext === 'xlsx')
    ) {
      const marker = Buffer.from('[Content_Types].xml', 'ascii');
      const windowSize = Math.min(stat.size, 64 * 1024);
      const headBuf = Buffer.alloc(windowSize);
      const { bytesRead: headRead } = await fd.read(headBuf, 0, windowSize, 0);
      let hasContentTypes = headBuf.subarray(0, headRead).includes(marker);
      if (!hasContentTypes && stat.size > windowSize) {
        const tailOffset = Math.max(0, stat.size - windowSize);
        const tailBuf = Buffer.alloc(windowSize);
        const { bytesRead: tailRead } = await fd.read(tailBuf, 0, windowSize, tailOffset);
        hasContentTypes = tailBuf.subarray(0, tailRead).includes(marker);
      }
      if (!hasContentTypes) {
        return null;
      }
    }

    return detected;
  } finally {
    await fd.close();
  }
}
