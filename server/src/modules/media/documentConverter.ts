import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function runProcessGroup(cmd: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const stderrChunks: Buffer[] = [];
    let stderrBytes = 0;
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
      reject(new Error(`Process timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrBytes < 65536) {
        stderrChunks.push(chunk);
        stderrBytes += chunk.length;
      }
    });

    child.on('error', (err) => {
      clearTimeout(timer);
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      if (settled) return;
      settled = true;
      if (code === 0) {
        resolve();
      } else {
        const stderrText = Buffer.concat(stderrChunks).toString('utf8').slice(0, 1000);
        reject(new Error(`Process exited with code ${code}: ${stderrText}`));
      }
    });
  });
}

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
const MAX_CONCURRENT_CONVERSIONS = 2;
let activeConversions = 0;
const conversionWaiters: Array<() => void> = [];

async function withConversionSlot<T>(fn: () => Promise<T>): Promise<T> {
  if (activeConversions >= MAX_CONCURRENT_CONVERSIONS) {
    await new Promise<void>((resolve) => conversionWaiters.push(resolve));
  }
  activeConversions += 1;
  try {
    return await fn();
  } finally {
    activeConversions -= 1;
    const next = conversionWaiters.shift();
    if (next) next();
  }
}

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

  return withConversionSlot(async () => {
    const { inputPath, ext, outDir, maxPages } = params;
    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `fauve-doc-${crypto.randomUUID().slice(0, 8)}-`));
    const loProfileDir = path.join(workDir, 'lo-profile');
    const loUserDir = path.join(loProfileDir, 'user');
    fs.mkdirSync(loUserDir, { recursive: true });
    fs.writeFileSync(
      path.join(loUserDir, 'registrymodifications.xcu'),
      `<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>
  <item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>1</value></prop></item>
  <item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item>
</oor:items>\n`,
      'utf8'
    );
    fs.mkdirSync(outDir, { recursive: true });

    try {
      let pdfPath = inputPath;

      if (ext.toLowerCase() !== 'pdf') {
        try {
          await runProcessGroup(
            'soffice',
            [
              '--headless',
              '--norestore',
              '--nologo',
              '--nofirststartwizard',
              `-env:UserInstallation=${pathToFileURL(loProfileDir).href}`,
              '--convert-to',
              'pdf',
              '--outdir',
              workDir,
              inputPath,
            ],
            90_000
          );
        } catch (err: unknown) {
          console.error('[documentConverter] LibreOffice conversion error:', err);
          throw new Error(
            'Không thể chuyển đổi tài liệu Office sang PDF trên máy chủ (LibreOffice).'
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
          ['-png', '-r', '144', '-scale-to', '1920', '-f', '1', '-l', String(maxPages), pdfPath, prefix],
          { timeout: 90_000, maxBuffer: 8 * 1024 * 1024 }
        );
      } catch (err: unknown) {
        console.error('[documentConverter] pdftoppm error:', err);
        throw new Error('Không thể render các trang PDF sang ảnh PNG (pdftoppm).');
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
  });
}
