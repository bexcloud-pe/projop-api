const express = require('express');
const router = express.Router();
const { addTicketAttachments } = require('../controllers/ticket-attachments.controller');

router.post('/tickets/:ticketId/attachments', addTicketAttachments);

module.exports = router;
