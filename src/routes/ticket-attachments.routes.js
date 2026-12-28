const express = require('express');
const router = express.Router();
const {
  addTicketAttachments,
  listTicketAttachmentsHandler,
  downloadTicketAttachment,
} = require('../controllers/ticket-attachments.controller');
const { requireTicketAccess } = require('../services/ticket-access');

const NOT_ALLOWED = 'Not allowed to access files of this ticket';

router.post('/tickets/:ticketId/attachments', addTicketAttachments);
router.get('/tickets/:ticketId/attachments', requireTicketAccess(NOT_ALLOWED), listTicketAttachmentsHandler);
router.get('/tickets/:ticketId/attachments/:fileName', requireTicketAccess(NOT_ALLOWED), downloadTicketAttachment);

module.exports = router;
