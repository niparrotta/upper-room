import { Router, type IRouter } from "express";
import healthRouter from "./health";
import meditationsRouter from "./meditations";
import authRouter from "./auth";
import notificationsRouter from "./notifications";
import adminMeditationsRouter from "./adminMeditations";
import adminUsersRouter from "./adminUsers";
import supportRouter from "./support";
import analyticsRouter from "./analytics";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/auth", authRouter);
router.use("/meditations", meditationsRouter);
router.use("/notifications", notificationsRouter);
router.use("/admin/meditations", adminMeditationsRouter);
router.use("/admin/users", adminUsersRouter);
router.use("/analytics", analyticsRouter);
// Support handles both the public POST /support intake and the
// owner-only GET /admin/support inbox; mounted at the API root so
// each route owns its own canonical path.
router.use(supportRouter);

export default router;
