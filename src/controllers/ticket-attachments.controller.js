// POST /tickets/:ticketId/attachments (multipart/form-data)
// HTTP in/out only: the upload work lives in ticket-attachments.service.

const multer = require('multer');
const pool = require('../config/db');
const { isId, ID_MESSAGE } = require('../validators/id-rules');
const { isAllowedExtension, getExtension, matchesMagicBytes, ALLOWED_EXTENSIONS } = require('../services/projop-upload.helpers');
const { uploadTicketAttachments } = require('../services/ticket-attachments.service');
const { ServiceError } = require('../services/service-error');

const MAX_FILES = 5;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 20 * 1024 * 1024;
const MAX_UPLOADED_BY_LENGTH = 120;

// Ownership rule: the ticket belongs to the caller when the caller created it
// (acs_objects.creation_user) OR the caller is an employee of the ticket's
// company (im_projects.company_id <- im_company_employee_rel, the same
// relation ]po[ uses to link customer contacts to their company).
const OWNERSHIP_SQL = `
  SELECT 1
  FROM im_tickets t
  JOIN im_projects p ON p.project_id = t.ticket_id
  JOIN acs_objects o ON o.object_id = t.ticket_id
  WHERE t.ticket_id = $1
    AND (
      o.creation_user = $2
      OR EXISTS (
        SELECT 1 FROM acs_rels r
        WHERE r.rel_type = 'im_company_employee_rel'
          AND r.object_id_one = p.company_id
          AND r.object_id_two = $2
      )
    )
`;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: MAX_FILES, fileSize: MAX_FILE_BYTES, fields: 6, fieldSize: 1024, parts: 12 },
  defParamCharset: 'utf8', // keep accents in original file names
}).array('files', MAX_FILES);

// Runs multer and turns its errors into a 400 response. Returns true when parsed.
const parseMultipart = (req, res) =>
  new Promise((resolve) => {
    upload(req, res, (err) => {
      if (!err) return resolve(true);
      const message =
        err.code === 'LIMIT_FILE_SIZE' ? 'File exceeds the 10 MB limit'
        : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `At most ${MAX_FILES} files are allowed`
        : 'Invalid multipart request';
      res.status(400).json({ error: 'Invalid request', details: [{ field: 'files', message }] });
      return resolve(false);
    });
  });

const addTicketAttachments = async (req, res) => {
  const raw = req.params.ticketId;
  const ticketId = /^\d+$/.test(raw) ? Number(raw) : NaN;
  if (!isId(ticketId)) {
    return res.status(400).json({
      error: 'Invalid request',
      details: [{ field: 'ticketId', message: ID_MESSAGE }],
    });
  }

  if (!(await parseMultipart(req, res))) return;

  const files = req.files || [];
  const rawOwner = typeof req.body?.ownerUserId === 'string' ? req.body.ownerUserId.trim() : '';
  const ownerUserId = /^\d+$/.test(rawOwner) ? Number(rawOwner) : NaN;
  const uploadedBy = typeof req.body?.uploadedBy === 'string' ? req.body.uploadedBy.trim() : '';
  const details = [];

  if (files.length === 0) {
    details.push({ field: 'files', message: `must contain between 1 and ${MAX_FILES} files` });
  }
  if (!isId(ownerUserId)) {
    details.push({ field: 'ownerUserId', message: ID_MESSAGE });
  }
  if (files.reduce((sum, f) => sum + f.size, 0) > MAX_TOTAL_BYTES) {
    details.push({ field: 'files', message: 'Total size exceeds the 20 MB limit' });
  }
  for (const f of files) {
    if (!isAllowedExtension(f.originalname)) {
      details.push({
        field: 'files',
        message: `${f.originalname}: extension not allowed (allowed: ${ALLOWED_EXTENSIONS.join(', ')})`,
      });
    } else if (!matchesMagicBytes(getExtension(f.originalname), f.buffer)) {
      details.push({ field: 'files', message: `${f.originalname}: content does not match its extension` });
    }
  }
  if (uploadedBy.length > MAX_UPLOADED_BY_LENGTH) {
    details.push({ field: 'uploadedBy', message: `must be at most ${MAX_UPLOADED_BY_LENGTH} characters` });
  }
  if (details.length > 0) {
    return res.status(400).json({ error: 'Invalid request', details });
  }

  try {
    const { rowCount } = await pool.query('SELECT 1 FROM im_tickets WHERE ticket_id = $1', [ticketId]);
    if (rowCount === 0) {
      return res.status(404).json({ error: 'Ticket not found' });
    }
    const owned = await pool.query(OWNERSHIP_SQL, [ticketId, ownerUserId]);
    if (owned.rowCount === 0) {
      return res.status(403).json({ error: 'Not allowed to attach files to this ticket' });
    }

    // eslint-disable-next-line no-control-regex
    const cleanUploadedBy = uploadedBy.replace(/[\u0000-\u001f\u007f]/g, ' ');
    const { uploaded, failed } = await uploadTicketAttachments({ ticketId, files, uploadedBy: cleanUploadedBy });

    if (uploaded.length === 0) {
      return res.status(502).json({ error: 'No se pudieron subir los adjuntos', failed });
    }
    return res.status(201).json({ ticketId, uploaded, failed });
  } catch (err) {
    if (err instanceof ServiceError) {
      const body = { error: err.message };
      if (err.details) body.details = err.details;
      return res.status(err.status).json(body);
    }
    // Never leak internal details to the client: log them here only.
    console.error('addTicketAttachments:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = { addTicketAttachments };
