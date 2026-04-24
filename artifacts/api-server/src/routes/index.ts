import { Router, type IRouter } from "express";
import healthRouter from "./health";
import meditationsRouter from "./meditations";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/meditations", meditationsRouter);

export default router;
