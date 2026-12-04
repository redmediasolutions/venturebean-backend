import "server-only";

/**
 * Cloudflare R2 storage (S3-compatible) — locked to the `venturebean/` prefix
 * inside the shared `red-media-assets` bucket.
 */
import { DeleteObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

export const S3_BUCKET = process.env.R2_BUCKET || "red-media-assets";
export const R2_KEY_PREFIX = (process.env.R2_KEY_PREFIX || "venturebean").replace(/^\/+|\/+$/g, "");

const R2_ACCOUNT_ID = process.env.R2_ACCOUNT_ID;
const R2_ENDPOINT = R2_ACCOUNT_ID ? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com` : undefined;

export const S3_PUBLIC_BASE_URL = (
  process.env.R2_PUBLIC_BASE_URL || "https://assets.redmediasolutions.in"
).replace(/\/+$/, "");

let client: S3Client | undefined;
function s3(): S3Client {
  if (!client) {
    const accessKeyId = process.env.R2_ACCESS_KEY_ID;
    const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;

    client = new S3Client({
      region: "auto",
      endpoint: R2_ENDPOINT,
      credentials: accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined,
    });
  }
  return client;
}

/** Ensures every object key starts with `venturebean/` without double-prefixing. */
export function scopedKey(key: string): string {
  const clean = key.replace(/^\/+/, "");
  return clean.startsWith(`${R2_KEY_PREFIX}/`) ? clean : `${R2_KEY_PREFIX}/${clean}`;
}

export function s3PublicUrl(key: string) {
  const fullKey = scopedKey(key);
  return `${S3_PUBLIC_BASE_URL}/${fullKey.split("/").map(encodeURIComponent).join("/")}`;
}

export async function uploadToS3(key: string, body: Buffer, contentType: string) {
  const fullKey = scopedKey(key);
  await s3().send(
    new PutObjectCommand({
      Bucket: S3_BUCKET,
      Key: fullKey,
      Body: body,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000, immutable",
    })
  );
  return s3PublicUrl(fullKey);
}

export async function deleteFromS3(key: string) {
  const clean = key.replace(/^\/+/, "");
  if (!clean.startsWith(`${R2_KEY_PREFIX}/`)) {
    throw new Error(`Refusing to delete key outside ${R2_KEY_PREFIX}/: ${key}`);
  }
  await s3().send(new DeleteObjectCommand({ Bucket: S3_BUCKET, Key: clean }));
}

/** "My Photo (1).JPG" → "my-photo-1.jpg" */
export function safeFileName(name: string): string {
  const dot = name.lastIndexOf(".");
  const base = (dot > 0 ? name.slice(0, dot) : name)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase().replace(/[^a-z0-9]/g, "") : "";
  return `${base || "file"}${ext ? "." + ext : ""}`;
}
