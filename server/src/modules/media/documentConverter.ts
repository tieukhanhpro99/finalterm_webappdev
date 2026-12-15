import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface ConvertDocumentParams {
  inputPath: string;
  ext: string;
  outDir: string;
  maxPages: number;
}

export type DocumentConverterFn = (
  params: ConvertDocumentParams
) => Promise<{ pageCount: number }>;

let customConverterForTest: DocumentConverterFn | null = null;

export function setDocumentConverterForTest(fn: DocumentConverterFn | null): void {
  customConverterForTest = fn;
}

function extractTrailingNumber(filename: string): number {
  const match = /-(\d+)\.png$/i.exec(filename);
  return match ? Number.parseInt(match[1], 10) : 0;
}

export async function convertDocumentToPageImages(
  params: ConvertDocumentParams
): Promise<{ pageCount: number }> {
  if (customConverterForTest) {
    return customConverterForTest(params);
  }

  const { inputPath, ext, outDir, maxPages } = params;
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `fauve-doc-${crypto.randomUUID().slice(0, 8)}-`));
  const loProfileDir = path.join(workDir, 'lo-profile');
  fs.mkdirSync(loProfileDir, { recursive: true });
  fs.mkdirSync(outDir, { recursive: true });

  try {
    let pdfPath = inputPath;

    if (ext.toLowerCase() !== 'pdf') {
      try {
        await execFileAsync(
          'soffice',
          [
            '--headless',
            '--nologo',
            '--nofirststartwizard',
            `-env:UserInstallation=file://${loProfileDir}`,
            '--convert-to',
            'pdf',
            '--outdir',
            workDir,
            inputPath,
          ],
          { timeout: 90_000, maxBuffer: 8 * 1024 * 1024 }
        );
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(
          `Không thể chuyển đổi tài liệu Office sang PDF trên máy chủ (LibreOffice): ${msg}`
        );
      }

      const generatedPdf = fs.readdirSync(workDir).find((f) => f.toLowerCase().endsWith('.pdf'));
      if (!generatedPdf) {
        throw new Error('LibreOffice không tạo được tệp PDF từ tài liệu đã tải lên.');
      }
      pdfPath = path.join(workDir, generatedPdf);
    }

    const prefix = path.join(workDir, 'page');
    try {
      await execFileAsync(
        'pdftoppm',
        ['-png', '-r', '144', '-f', '1', '-l', String(maxPages), pdfPath, prefix],
        { timeout: 90_000, maxBuffer: 8 * 1024 * 1024 }
      );
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`Không thể render các trang PDF sang ảnh PNG (pdftoppm): ${msg}`);
    }

    const pagePngs = fs
      .readdirSync(workDir)
      .filter((f) => /^page-\d+\.png$/i.test(f))
      .sort((a, b) => extractTrailingNumber(a) - extractTrailingNumber(b));

    if (pagePngs.length === 0) {
      throw new Error('Tài liệu không có trang nào để trình chiếu.');
    }

    let pageNum = 0;
    for (const file of pagePngs.slice(0, maxPages)) {
      pageNum += 1;
      const src = path.join(workDir, file);
      const dest = path.join(outDir, `${pageNum}.png`);
      fs.copyFileSync(src, dest);
    }

    return { pageCount: pageNum };
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
