// GET /companies/:companyId/current-child-projects
// Monthly child projects (Ticket Container under a yearly Ticket Container)
// that are Open and whose date range covers today, for one company.
// A company can have several (one per contract), so the client must let the
// user choose. Dates are compared in Lima time, where ]po[ months start.

const pool = require('../config/db');
const { isId, ID_MESSAGE } = require('../validators/id-rules');

const TICKET_CONTAINER_TYPE_ID = 2502;
const PROJECT_STATUS_OPEN_ID = 76;

const CURRENT_CHILD_PROJECTS_SQL = `
  SELECT c.project_id   AS "projectId",
         c.project_name AS "projectName",
         p.project_id   AS "parentId",
         p.project_name AS "parentName",
         c.program_id   AS "programId",
         c.start_date   AS "startDate",
         c.end_date     AS "endDate"
  FROM im_projects c
  JOIN im_projects p ON p.project_id = c.parent_id
  WHERE c.company_id = $1
    AND c.project_type_id = $2
    AND p.project_type_id = $2
    AND p.parent_id IS NULL
    AND c.project_status_id = $3
    AND (now() AT TIME ZONE 'America/Lima')::date
        BETWEEN (c.start_date AT TIME ZONE 'America/Lima')::date
            AND (c.end_date   AT TIME ZONE 'America/Lima')::date
  ORDER BY p.project_name, c.project_name
`;

const getCurrentChildProjects = async (req, res) => {
  const raw = req.params.companyId;
  const companyId = /^\d+$/.test(raw) ? Number(raw) : NaN;

  if (!isId(companyId)) {
    return res.status(400).json({
      error: 'Invalid request',
      details: [{ field: 'companyId', message: ID_MESSAGE }],
    });
  }

  try {
    const { rows } = await pool.query(CURRENT_CHILD_PROJECTS_SQL, [
      companyId,
      TICKET_CONTAINER_TYPE_ID,
      PROJECT_STATUS_OPEN_ID,
    ]);
    return res.status(200).json(rows);
  } catch (err) {
    // Never leak SQL details to the client: log them here only.
    console.error('getCurrentChildProjects:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
};

module.exports = { getCurrentChildProjects };
