const express = require('express');
const router = express.Router();
const { getCurrentChildProjects } = require('../controllers/child-projects.controller');

router.get('/companies/:companyId/current-child-projects', getCurrentChildProjects);

module.exports = router;
