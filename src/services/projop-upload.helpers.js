// Pure helpers for uploading ticket attachments to ]project-open[.
// No I/O here so they can be unit tested (see test/projop-upload.helpers.test.js).

const ALLOWED_EXTENSIONS = [
  'pdf', 'png', 'jpg', 'jpeg', 'gif', 'webp', 'docx', 'xlsx', 'pptx',
  'txt', 'csv', 'log', 'zip',
];
const MAX_FILE_NAME_LENGTH = 120;
const MAX_REASON_LENGTH = 200;

const getExtension = (fileName) => {
  const name = String(fileName || '');
  const idx = name.lastIndexOf('.');
  if (idx <= 0 || idx === name.length - 1) return '';
  return name.slice(idx + 1).toLowerCase();
};

const isAllowedExtension = (fileName) => ALLOWED_EXTENSIONS.includes(getExtension(fileName));

// ]po[ upload-2.tcl rejects names outside [0-9A-Za-z_.-] (FilenameCharactersSupported
// = alphanum) and any name containing "..". Strip accents, replace the rest with '-'.
const sanitizeFileName = (fileName) => {
  const justName = String(fileName || '').split(/[\\/]/).pop();
  const normalized = justName.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  const idx = normalized.lastIndexOf('.');
  const rawBase = idx > 0 ? normalized.slice(0, idx) : normalized;
  const rawExt = idx > 0 ? normalized.slice(idx + 1) : '';

  const ext = rawExt.replace(/[^A-Za-z0-9]/g, '');
  const maxBase = MAX_FILE_NAME_LENGTH - (ext ? ext.length + 1 : 0);
  let base = rawBase
    .replace(/[^A-Za-z0-9._-]/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  base = base.slice(0, maxBase).replace(/[-.]+$/g, '');
  if (!base) base = 'file';

  return ext ? `${base}.${ext}` : base;
};

const pad = (n, len = 2) => String(n).padStart(len, '0');

// Unique name stored in ]po[ so two uploads never overwrite each other
// (upload-2 does `file copy -force`): <YYYYMMDD-HHmmss UTC>-<index>-<sanitized name>.
const buildStoredFileName = (originalName, date, index) => {
  const stamp =
    `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}-` +
    `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}`;
  const prefix = `${stamp}-${index}-`;
  const safe = sanitizeFileName(originalName);
  const idx = safe.lastIndexOf('.');
  const ext = idx > 0 ? safe.slice(idx) : '';
  const base = idx > 0 ? safe.slice(0, idx) : safe;
  const room = Math.max(1, MAX_FILE_NAME_LENGTH - prefix.length - ext.length);
  return `${prefix}${base.slice(0, room).replace(/[-.]+$/g, '') || 'file'}${ext}`;
};

const startsWith = (buf, bytes, offset = 0) =>
  buf.length >= offset + bytes.length && bytes.every((v, i) => buf[offset + i] === v);
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];
const TEXT_SCAN_BYTES = 8192;

// Checks the file content really matches its extension (the client-sent
// extension and MIME type are not trustworthy). Text formats have no
// signature, so they are only rejected when they look binary (NUL bytes).
const matchesMagicBytes = (ext, buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) return false;
  switch (String(ext || '').toLowerCase()) {
    case 'pdf': return startsWith(buffer, ascii('%PDF-'));
    case 'png': return startsWith(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'jpg':
    case 'jpeg': return startsWith(buffer, [0xff, 0xd8, 0xff]);
    case 'gif': return startsWith(buffer, ascii('GIF87a')) || startsWith(buffer, ascii('GIF89a'));
    case 'webp': return startsWith(buffer, ascii('RIFF')) && startsWith(buffer, ascii('WEBP'), 8);
    case 'docx':
    case 'xlsx':
    case 'pptx':
    case 'zip': return startsWith(buffer, ZIP_MAGIC);
    case 'txt':
    case 'csv':
    case 'log': return !buffer.subarray(0, TEXT_SCAN_BYTES).includes(0);
    default: return false;
  }
};

// Fixed failure codes: raw ]po[ text (HTML, paths) is only logged server-side.
const FAILURE_MESSAGES = {
  permission_denied: 'Permission denied on the ticket folder',
  invalid_name: 'File name rejected',
  folder_unavailable: 'Ticket folder unavailable',
  rejected: 'File rejected by the document store',
  network: 'Document store unreachable',
};

const classifyFailure = ({ reason, folderMissing } = {}) => {
  if (folderMissing) return 'folder_unavailable';
  const text = String(reason || '');
  if (/permission/i.test(text)) return 'permission_denied';
  if (/file\s?name|characters/i.test(text)) return 'invalid_name';
  return 'rejected';
};

// Builds a Cookie header from Set-Cookie values: keeps name=value, skips
// expired or empty cookies, and the last value of a repeated name wins.
const extractCookieHeader = (setCookies) => {
  const jar = new Map();
  for (const raw of setCookies || []) {
    const parts = String(raw).split(';');
    const pair = parts[0].trim();
    const eq = pair.indexOf('=');
    if (eq <= 0) continue;
    const name = pair.slice(0, eq);
    const value = pair.slice(eq + 1);

    const attrs = parts.slice(1).map((p) => p.trim().toLowerCase());
    const maxAge = attrs.find((a) => a.startsWith('max-age='));
    const expires = attrs.find((a) => a.startsWith('expires='));
    const expired =
      (maxAge && Number(maxAge.slice(8)) <= 0) ||
      (expires && Date.parse(expires.slice(8)) < Date.now());

    if (expired || value === '') {
      jar.delete(name);
      continue;
    }
    jar.set(name, value);
  }
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
};

const toShortText = (html) => {
  let text = String(html || '');
  const slave = /<div id="slave_content">([\s\S]*)/i.exec(text);
  if (slave) text = slave[1];
  text = text
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
  // ad_return_complaint wraps the message between these phrases, after the master template menus.
  const complaint = /We had (?:a|some) problems? with your input:\s*([\s\S]*?)\s*Please back up/i.exec(text);
  if (complaint) text = complaint[1];
  return text.slice(0, MAX_REASON_LENGTH);
};

// upload-2.tcl answers 200 + "Upload Successful" page on success, a 422 complaint
// page (ad_return_complaint) on validation errors, and a 3xx to /register when the
// session is not valid (auth::require_login).
const interpretUploadResponse = ({ status, body }) => {
  if (status >= 300 && status < 400) {
    return { ok: false, loginRequired: true, reason: 'ProjOP session is not valid' };
  }
  if (status === 200 && /Upload Successful/i.test(body || '')) return { ok: true };

  const reason = toShortText(body) || `Upload rejected (HTTP ${status})`;
  const result = { ok: false, reason };
  // upload-2 does a plain `file copy`; a missing ticket folder surfaces as ENOENT.
  if (/Error writing upload file|no such file or directory/i.test(body || '')) result.folderMissing = true;
  return result;
};

module.exports = {
  ALLOWED_EXTENSIONS,
  getExtension,
  isAllowedExtension,
  sanitizeFileName,
  buildStoredFileName,
  matchesMagicBytes,
  classifyFailure,
  FAILURE_MESSAGES,
  extractCookieHeader,
  interpretUploadResponse,
};
