// Shared ticket access checks for the attachment endpoints.

const pool = require('../config/db');
const { isId, ID_MESSAGE } = require('../validators/id-rules');
const { ServiceError } = require('./service-error');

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

// Strict positive-integer parse: returns NaN for anything else.
const parseNumericId = (raw) => (typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN);

const invalidIdDetails = (field) => [{ field, message: ID_MESSAGE }];

/**
 * Throws ServiceError 404 when the ticket does not exist and 403 when the
 * caller does not own it.
 */
const assertTicketAccess = async (ticketId, ownerUserId, forbiddenMessage) => {
  const { rowCount } = await pool.query('SELECT 1 FROM im_tickets WHERE ticket_id = $1', [ticketId]);
  if (rowCount === 0) throw new ServiceError(404, 'Ticket not found');
  const owned = await pool.query(OWNERSHIP_SQL, [ticketId, ownerUserId]);
  if (owned.rowCount === 0) throw new ServiceError(403, forbiddenMessage);
};

/**
 * Validates :ticketId and ?ownerUserId, then checks ticket access. Sets
 * req.ticketId / req.ownerUserId for the next handler.
 */
const requireTicketAccess = (forbiddenMessage) => async (req, res, next) => {
  const ticketId = parseNumericId(req.params.ticketId);
  const ownerUserId = parseNumericId(req.query.ownerUserId);
  const details = [];
  if (!isId(ticketId)) details.push(...invalidIdDetails('ticketId'));
  if (!isId(ownerUserId)) details.push(...invalidIdDetails('ownerUserId'));
  if (details.length > 0) return res.status(400).json({ error: 'Invalid request', details });

  try {
    await assertTicketAccess(ticketId, ownerUserId, forbiddenMessage);
  } catch (err) {
    if (err instanceof ServiceError) return res.status(err.status).json({ error: err.message });
    console.error('requireTicketAccess:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
  req.ticketId = ticketId;
  req.ownerUserId = ownerUserId;
  return next();
};

module.exports = { OWNERSHIP_SQL, parseNumericId, assertTicketAccess, requireTicketAccess };
