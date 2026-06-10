import express from 'express';
import SubjectsRouter from './subjects/subjects';
import GradesRouter from './grades/grades';

const router = express.Router();
router.use(SubjectsRouter);
router.use(GradesRouter);

export default router;
