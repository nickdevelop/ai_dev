export type SupportedImageMimeType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";

export interface ImageAttachmentInput {
  id?: string;
  name?: string;
  mediaType?: string;
  mimeType?: string;
  data: string;
  size?: number;
  url?: string;
}

export interface NormalizedImageAttachment {
  id: string;
  name: string;
  mediaType: SupportedImageMimeType;
  data: string;
  size: number;
}

export interface EngineImageBlock {
  type: "image";
  data: string;
  mimeType: SupportedImageMimeType;
}

const VALID_MIME_TYPES = new Set<SupportedImageMimeType>([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

function normalizeMimeType(raw?: string): SupportedImageMimeType | null {
  if (typeof raw !== "string") return null;
  const clean = raw.split(";")[0]?.trim().toLowerCase() ?? "";
  if (VALID_MIME_TYPES.has(clean as SupportedImageMimeType)) {
    return clean as SupportedImageMimeType;
  }
  return null;
}

/**
 * Normalize untrusted image attachment payloads from HTTP requests into
 * validated base64 attachments safe to forward to Pi SDK and ACP engines.
 */
export function normalizeImageAttachments(raw: unknown): NormalizedImageAttachment[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  const out: NormalizedImageAttachment[] = [];

  for (let i = 0; i < raw.length; i += 1) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.data !== "string") continue;

    let data = rec.data.trim();
    let mediaType =
      normalizeMimeType(typeof rec.mediaType === "string" ? rec.mediaType : undefined) ??
      normalizeMimeType(typeof rec.mimeType === "string" ? rec.mimeType : undefined);

    if (data.startsWith("data:")) {
      const commaIdx = data.indexOf(",");
      if (commaIdx === -1) continue;
      const header = data.slice(5, commaIdx);
      const inferred = normalizeMimeType(header.split(";")[0]);
      if (!mediaType) mediaType = inferred;
      data = data.slice(commaIdx + 1).trim();
    }

    if (!data || !mediaType) continue;

    const size =
      typeof rec.size === "number" && Number.isFinite(rec.size) && rec.size >= 0
        ? rec.size
        : Buffer.byteLength(data, "base64");

    out.push({
      id: typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `img-${i + 1}`,
      name: typeof rec.name === "string" && rec.name.trim() ? rec.name.trim() : `image-${i + 1}`,
      mediaType,
      data,
      size,
    });
  }

  return out;
}

export function toEngineImageBlocks(raw: unknown): EngineImageBlock[] {
  return normalizeImageAttachments(raw).map((img) => ({
    type: "image",
    data: img.data,
    mimeType: img.mediaType,
  }));
}
