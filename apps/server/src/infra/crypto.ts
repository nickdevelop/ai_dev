import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export class SecretCipher {
  private readonly key: Buffer;

  constructor(masterKeyHex: string) {
    const buf = Buffer.from(masterKeyHex, "hex");
    if (buf.length !== 32) {
      throw new Error("Master key must be 32 bytes (64 hex chars).");
    }
    this.key = buf;
  }

  static loadOrCreate(dataDir: string, envKey?: string): SecretCipher {
    if (envKey && /^[a-fA-F0-9]{64}$/.test(envKey)) {
      return new SecretCipher(envKey);
    }
    mkdirSync(dataDir, { recursive: true });
    const keyPath = join(dataDir, ".master.key");
    if (existsSync(keyPath)) {
      const hex = readFileSync(keyPath, "utf8").trim();
      return new SecretCipher(hex);
    }
    const hex = randomBytes(32).toString("hex");
    writeFileSync(keyPath, `${hex}\n`, { encoding: "utf8", mode: 0o600 });
    return new SecretCipher(hex);
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
  }

  decrypt(ciphertext: string): string {
    if (!ciphertext) return "";
    const parts = ciphertext.split(":");
    if (parts.length !== 4 || parts[0] !== "v1") {
      throw new Error("Invalid encrypted secret format");
    }
    const iv = Buffer.from(parts[1], "base64");
    const tag = Buffer.from(parts[2], "base64");
    const data = Buffer.from(parts[3], "base64");
    const decipher = createDecipheriv("aes-256-gcm", this.key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  }

  signToken(payload: Record<string, unknown>): string {
    const body = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = createHmac("sha256", this.key).update(body).digest("base64url");
    return `${body}.${sig}`;
  }

  verifyToken<T extends Record<string, unknown>>(token: string): T | null {
    const dot = token.indexOf(".");
    if (dot <= 0) return null;
    const body = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = createHmac("sha256", this.key).update(body).digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as T & { exp?: number };
      if (typeof parsed.exp === "number" && Date.now() > parsed.exp) return null;
      return parsed;
    } catch {
      return null;
    }
  }
}

export function maskSecret(raw: string): string {
  if (!raw) return "";
  if (raw.length <= 8) return "****";
  return `${raw.slice(0, 4)}****${raw.slice(-4)}`;
}
