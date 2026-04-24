import { Router, type IRouter } from "express";
import healthRouter from "./health";
import meditationsRouter from "./meditations";
import authRouter from "./auth";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/auth", authRouter);
router.use("/meditations", meditationsRouter);

export default router;
