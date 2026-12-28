// Pure helpers for listing and downloading ticket attachments.
// No I/O here so they can be unit tested (see test/attachment-list.helpers.test.js).

const { getExtension } = require('./projop-upload.helpers');

const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;

// Content types served to the client. The upstream Content-Type is never trusted.
const CONTENT_TYPES = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  log: 'text/plain; charset=utf-8',
  zip: 'application/zip',
};
const INLINE_EXTENSIONS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'pdf'];
const FALLBACK_CONTENT_TYPE = 'application/octet-stream';

// Stamp added by buildStoredFileName: YYYYMMDD-HHmmss-<index>-
const STAMP_RE = /^\d{8}-\d{6}-\d+-(?=.)/;

// Names in im_fs_actions end with the real file name (the name is repeated as a folder).
const getAttachmentName = (filePath) => {
  const parts = String(filePath || '').split('/');
  return parts[parts.length - 1];
};

// True when the path is <...>/tickets/<company_path...>/<ticketNr>/<something>.
// Compares whole segments, so ticket 2925 never matches ticket 442925.
const belongsToTicketFolder = (filePath, ticketNr) => {
  const nr = String(ticketNr == null ? '' : ticketNr);
  if (!nr) return false;
  const segments = String(filePath || '').split('/').filter(Boolean);
  const root = segments.indexOf('tickets');
  if (root === -1) return false;
  for (let i = root + 2; i < segments.length - 1; i += 1) {
    if (segments[i] === nr) return true;
  }
  return false;
};

const getDisplayName = (name) => String(name || '').replace(STAMP_RE, '');

// Keeps only this ticket's files, one entry per name (latest upload wins), newest first.
const buildAttachmentList = (rows, ticketNr) => {
  const latest = new Map();
  for (const row of rows || []) {
    if (!belongsToTicketFolder(row.file_name, ticketNr)) continue;
    const name = getAttachmentName(row.file_name);
    if (!name) continue;
    const at = new Date(row.action_date).getTime();
    if (Number.isNaN(at)) continue;
    const prev = latest.get(name);
    if (!prev || prev.at < at) latest.set(name, { name, at });
  }
  return [...latest.values()]
    .sort((a, b) => b.at - a.at)
    .map(({ name, at }) => ({
      name,
      displayName: getDisplayName(name),
      extension: getExtension(name),
      uploadedAt: new Date(at).toISOString(),
    }));
};

// eslint-disable-next-line no-control-regex
const UNSAFE_NAME_RE = /[\\/\u0000-\u001f\u007f]/;
const isSafeFileName = (name) =>
  typeof name === 'string' && name.length > 0 && !UNSAFE_NAME_RE.test(name) && !name.includes('..');

const contentTypeFor = (ext) => CONTENT_TYPES[String(ext || '').toLowerCase()] || FALLBACK_CONTENT_TYPE;

const isInlineExtension = (ext) => INLINE_EXTENSIONS.includes(String(ext || '').toLowerCase());

const buildContentDisposition = (displayName, ext) => {
  // eslint-disable-next-line no-control-regex
  const clean = String(displayName || 'file').replace(/[\u0000-\u001f\u007f]/g, ' ');
  const ascii = clean.replace(/[^A-Za-z0-9 ._-]/g, '_');
  const encoded = encodeURIComponent(clean).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const type = isInlineExtension(ext) ? 'inline' : 'attachment';
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encoded}`;
};

// Escapes LIKE wildcards (use together with ESCAPE '\').
const escapeLike = (value) => String(value).replace(/[\\%_]/g, '\\$&');

module.exports = {
  MAX_DOWNLOAD_BYTES,
  getAttachmentName,
  belongsToTicketFolder,
  getDisplayName,
  buildAttachmentList,
  isSafeFileName,
  contentTypeFor,
  isInlineExtension,
  buildContentDisposition,
  escapeLike,
};
