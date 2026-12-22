import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const DEFAULT_MAX_INLINE_BYTES = 65536; // 64 KB

export class BlobStore {
  private readonly blobsDir: string;

  constructor(dataDir: string) {
    this.blobsDir = join(dataDir, "blobs");
    mkdirSync(this.blobsDir, { recursive: true });
  }

  /**
   * Truncate oversized tool outputs and persist the full payload to data/blobs/<sha256>.txt.
   */
  maybeOffload(
    content: string,
    maxInlineBytes: number = DEFAULT_MAX_INLINE_BYTES
  ): { output: string; truncated: boolean; blobRef?: string } {
    const byteLen = Buffer.byteLength(content, "utf8");
    if (byteLen <= maxInlineBytes) {
      return { output: content, truncated: false };
    }

    const hash = createHash("sha256").update(content, "utf8").digest("hex");
    const filePath = join(this.blobsDir, `${hash}.txt`);
    if (!existsSync(filePath)) {
      writeFileSync(filePath, content, "utf8");
    }

    const previewBytes = Math.min(maxInlineBytes, 8192);
    const preview = Buffer.from(content, "utf8").subarray(0, previewBytes).toString("utf8");
    return {
      output: `${preview}\n\n... [truncated ${byteLen - previewBytes} bytes, full output stored in blob ${hash.slice(0, 12)}]`,
      truncated: true,
      blobRef: hash,
    };
  }

  read(blobRef: string): string | null {
    if (!/^[a-f0-9]{64}$/.test(blobRef)) return null;
    const filePath = join(this.blobsDir, `${blobRef}.txt`);
    if (!existsSync(filePath)) return null;
    return readFileSync(filePath, "utf8");
  }
}
