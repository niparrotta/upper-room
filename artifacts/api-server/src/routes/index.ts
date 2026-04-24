import { Router, type IRouter } from "express";
import healthRouter from "./health";
import meditationsRouter from "./meditations";
import authRouter from "./auth";
import notificationsRouter from "./notifications";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/auth", authRouter);
router.use("/meditations", meditationsRouter);
router.use("/notifications", notificationsRouter);

export default router;
