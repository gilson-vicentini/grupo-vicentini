const ALLOWED_MIME = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  "application/vnd.ms-powerpoint",
  "text/plain",
]);

const MAX_BYTES = 4 * 1024 * 1024; // 4 MiB — Postgres-safe for Apps

export function validateAttachmentMeta({ filename, mimeType, byteSize }) {
  const name = String(filename || "")
    .replace(/[/\\]/g, "")
    .trim()
    .slice(0, 160);
  const mime = String(mimeType || "").trim().toLowerCase().slice(0, 120);
  const size = Number(byteSize);
  if (!name || !mime || !Number.isFinite(size) || size <= 0) {
    const err = new Error("invalid_attachment");
    err.status = 400;
    throw err;
  }
  if (size > MAX_BYTES) {
    const err = new Error("attachment_too_large");
    err.status = 413;
    throw err;
  }
  if (!ALLOWED_MIME.has(mime)) {
    const err = new Error("attachment_type_not_allowed");
    err.status = 400;
    throw err;
  }
  return { filename: name, mimeType: mime, byteSize: size };
}

export function decodeBase64Payload(raw, maxBytes = MAX_BYTES) {
  const text = String(raw || "");
  const cleaned = text.includes(",") ? text.split(",").pop() : text;
  const buf = Buffer.from(cleaned, "base64");
  if (!buf.length || buf.length > maxBytes) {
    const err = new Error(buf.length > maxBytes ? "attachment_too_large" : "invalid_attachment");
    err.status = buf.length > maxBytes ? 413 : 400;
    throw err;
  }
  return buf;
}

export { MAX_BYTES, ALLOWED_MIME };
