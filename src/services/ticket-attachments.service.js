// Ticket attachment upload service.
//
// Uploads files to the ]po[ file storage of a ticket by replaying what the
// ]po[ UI does, without touching ]po[ code:
//   1. POST /intranet/auto-login (email + password, form body) -> session cookies
//   2. POST /intranet-filestorage/upload-2 (multipart, one file per call)
// /intranet-rest/auto-login is not used: it is broken in this ]po[ version
// (the json branch references an undefined $auto_token and xml is rejected).
// The session cookie is cached in memory for a few minutes. Credentials, tokens
// and cookies are never logged.

const { Readable, Transform } = require('stream');
const config = require('../config/config');
const pool = require('../config/db');
const { ServiceError } = require('./service-error');
const {
  buildStoredFileName,
  classifyFailure,
  FAILURE_MESSAGES,
  extractCookieHeader,
  interpretUploadResponse,
} = require('./projop-upload.helpers');
const {
  MAX_DOWNLOAD_BYTES,
  buildAttachmentList,
  escapeLike,
  isSafeFileName,
} = require('./attachment-list.helpers');

const REQUEST_TIMEOUT_MS = 30000;
const SESSION_TTL_MS = 10 * 60 * 1000;

// { cookie, expiresAt } shared by all requests of this process.
let session = null;
let loginInFlight = null;

const getProjopConfig = () => {
  const baseUrl = (config.PROJOP_BASE_URL || '').trim().replace(/\/+$/, '');
  const user = config.PROJOP_REST_USER;
  const password = config.PROJOP_REST_PASSWORD;
  if (!baseUrl || !user || !password) {
    throw new ServiceError(503, 'Attachment service is not configured');
  }
  return { baseUrl, user, password };
};

const timeoutSignal = () => AbortSignal.timeout(REQUEST_TIMEOUT_MS);

const doLogin = async ({ baseUrl, user, password }) => {
  // Credentials travel in the form body, not the query string, to keep them out of access logs.
  const res = await fetch(`${baseUrl}/intranet/auto-login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: user, password, url: '/intranet/' }),
    signal: timeoutSignal(),
  });
  // Success redirects to `url` with session cookies; bad credentials return a 200 complaint page.
  const isRedirect = res.status >= 300 && res.status < 400;
  const cookie = isRedirect ? extractCookieHeader(res.headers.getSetCookie()) : '';
  if (!cookie) throw new ServiceError(502, 'Could not authenticate against ProjOP');

  session = { cookie, expiresAt: Date.now() + SESSION_TTL_MS };
  return session.cookie;
};

const getSessionCookie = async (cfg, { force = false } = {}) => {
  if (!force && session && session.expiresAt > Date.now()) return session.cookie;
  if (force) session = null;
  // Concurrent requests share one login.
  if (!loginInFlight) {
    loginInFlight = doLogin(cfg).finally(() => {
      loginInFlight = null;
    });
  }
  return loginInFlight;
};

const postFile = async (cfg, cookie, { ticketId, file, safeName, uploadedBy }) => {
  // safeName is the unique stored name (timestamp + index + sanitized original).
  const form = new FormData();
  form.append('folder_type', 'ticket');
  form.append('object_id', String(ticketId));
  form.append('bread_crum_path', '');
  form.append('return_url', '/intranet/');
  form.append('file_title', safeName);
  form.append('description', uploadedBy ? `Subido desde el portal por ${uploadedBy}` : 'Subido desde el portal');
  form.append('upload_file', new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' }), safeName);

  const res = await fetch(`${cfg.baseUrl}/intranet-filestorage/upload-2`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: form,
    redirect: 'manual',
    signal: timeoutSignal(),
  });
  const body = res.status >= 300 && res.status < 400 ? '' : await res.text();
  return interpretUploadResponse({ status: res.status, body });
};

// The ticket folder is created lazily by ]po[ when the ticket page renders its
// file storage component; upload-2 only copies and fails if it does not exist.
const touchTicketFolder = async (cfg, cookie, ticketId) => {
  const query = new URLSearchParams({ ticket_id: String(ticketId), form_mode: 'display' });
  try {
    const res = await fetch(`${cfg.baseUrl}/intranet-helpdesk/new?${query}`, {
      headers: { Cookie: cookie },
      redirect: 'manual',
      signal: timeoutSignal(),
    });
    await res.arrayBuffer();
  } catch (err) {
    console.error('touchTicketFolder failed:', err.name);
  }
};

const uploadOne = async (cfg, { ticketId, file, uploadedBy, safeName }) => {
  const args = { ticketId, file, safeName, uploadedBy };

  let cookie = await getSessionCookie(cfg);
  let result = await postFile(cfg, cookie, args);

  if (!result.ok && result.loginRequired) {
    cookie = await getSessionCookie(cfg, { force: true });
    result = await postFile(cfg, cookie, args);
  }
  if (!result.ok && result.folderMissing) {
    await touchTicketFolder(cfg, cookie, ticketId);
    result = await postFile(cfg, cookie, args);
  }
  return result;
};

/**
 * Uploads files to a ticket's file storage in ]po[, one by one.
 *
 * @param {{ ticketId: number, files: Array, uploadedBy?: string }} input
 * @returns {Promise<{ uploaded: Array<{fileName: string, storedName: string, size: number}>, failed: Array<{fileName: string, code: string, reason: string}> }>}
 * @throws {ServiceError} 503 when not configured, 502 when ProjOP login fails.
 */
const uploadTicketAttachments = async ({ ticketId, files, uploadedBy }) => {
  const cfg = getProjopConfig();
  const uploaded = [];
  const failed = [];

  // Tickets created from the portal were never opened in ]po[, so their folder
  // does not exist yet. Render the ticket page once up front to create it.
  await touchTicketFolder(cfg, await getSessionCookie(cfg), ticketId);

  const now = new Date();
  for (const [index, file] of files.entries()) {
    const safeName = buildStoredFileName(file.originalname, now, index);
    try {
      const result = await uploadOne(cfg, { ticketId, file, uploadedBy, safeName });
      if (result.ok) {
        uploaded.push({ fileName: file.originalname, storedName: safeName, size: file.size });
      } else {
        // Raw ]po[ text only goes to the server log, never to the client.
        const code = classifyFailure(result);
        console.error(`uploadTicketAttachments: ticket ${ticketId} file ${safeName} rejected (${code}):`, result.reason);
        failed.push({ fileName: file.originalname, code, reason: FAILURE_MESSAGES[code] });
      }
    } catch (err) {
      if (err instanceof ServiceError) throw err;
      console.error('uploadTicketAttachments:', err.name, err.message);
      failed.push({ fileName: file.originalname, code: 'network', reason: FAILURE_MESSAGES.network });
    }
  }
  return { uploaded, failed };
};

// Uploads (and only uploads) are logged in im_fs_actions (action_type_id 2420);
// im_fs_files is empty because ]po[ keeps files on disk. Deletes are not logged,
// so a listed file may be gone: the download handles that as a 404.
const ACTION_TYPE_UPLOAD = 2420;

/**
 * Lists the attachments uploaded to a ticket (newest first, deduplicated by name).
 *
 * @returns {Promise<Array<{name: string, displayName: string, extension: string, uploadedAt: string}>>}
 */
const listTicketAttachments = async (ticketId) => {
  const project = await pool.query('SELECT project_nr FROM im_projects WHERE project_id = $1', [ticketId]);
  const ticketNr = project.rows[0] && project.rows[0].project_nr;
  if (!ticketNr) return [];

  // The LIKE is only a prefilter; buildAttachmentList re-checks whole path segments.
  const pattern = `%/tickets/%/${escapeLike(ticketNr)}/%`;
  const { rows } = await pool.query(
    `SELECT file_name, action_date
       FROM im_fs_actions
      WHERE action_type_id = $1
        AND file_name LIKE $2 ESCAPE '\\'`,
    [ACTION_TYPE_UPLOAD, pattern]
  );
  return buildAttachmentList(rows, ticketNr);
};

const fetchAttachmentOnce = (cfg, cookie, ticketId, fileName) =>
  fetch(`${cfg.baseUrl}/intranet/download/ticket/${ticketId}/${encodeURIComponent(fileName)}`, {
    headers: { Cookie: cookie },
    redirect: 'manual',
    signal: timeoutSignal(),
  });

const isRedirect = (res) => res.status >= 300 && res.status < 400;

// Aborts the stream when it goes over the cap (Content-Length may be absent or wrong).
const capBytes = (limit) => {
  let seen = 0;
  return new Transform({
    transform(chunk, _enc, cb) {
      seen += chunk.length;
      if (seen > limit) return cb(new Error('Attachment exceeds the size limit'));
      return cb(null, chunk);
    },
  });
};

/**
 * Downloads one attachment from ]po[. The caller must have validated that
 * `fileName` is in the ticket's attachment list.
 *
 * @returns {Promise<{ stream: Readable, limiter: Transform, contentLength: number|null }>}
 * @throws {ServiceError} 404 file gone, 413 too large, 502 upstream problems, 503 not configured.
 */
const downloadTicketAttachment = async (ticketId, fileName) => {
  if (!isSafeFileName(fileName)) throw new ServiceError(404, 'Attachment not available');
  const cfg = getProjopConfig();

  let res;
  try {
    res = await fetchAttachmentOnce(cfg, await getSessionCookie(cfg), ticketId, fileName);
    if (isRedirect(res)) {
      await res.body?.cancel();
      res = await fetchAttachmentOnce(cfg, await getSessionCookie(cfg, { force: true }), ticketId, fileName);
    }
  } catch (err) {
    if (err instanceof ServiceError) throw err;
    console.error('downloadTicketAttachment:', err.name);
    throw new ServiceError(502, 'Document store unreachable');
  }

  if (isRedirect(res)) {
    await res.body?.cancel();
    throw new ServiceError(502, 'ProjOP session is not valid');
  }
  if (res.status === 404) {
    await res.body?.cancel();
    throw new ServiceError(404, 'Attachment not available');
  }
  if (!res.ok || !res.body) {
    await res.body?.cancel();
    console.error(`downloadTicketAttachment: ticket ${ticketId} upstream status ${res.status}`);
    throw new ServiceError(502, 'Document store error');
  }

  const length = Number(res.headers.get('content-length'));
  const contentLength = Number.isFinite(length) && length >= 0 && res.headers.has('content-length') ? length : null;
  if (contentLength !== null && contentLength > MAX_DOWNLOAD_BYTES) {
    await res.body.cancel();
    throw new ServiceError(413, 'Attachment is too large');
  }

  // The caller pipes stream -> limiter -> response with stream.pipeline so errors propagate.
  return { stream: Readable.fromWeb(res.body), limiter: capBytes(MAX_DOWNLOAD_BYTES), contentLength };
};

module.exports = { uploadTicketAttachments, listTicketAttachments, downloadTicketAttachment };
