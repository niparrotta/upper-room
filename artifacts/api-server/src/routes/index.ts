import { Router, type IRouter } from "express";
import healthRouter from "./health";
import meditationsRouter from "./meditations";
import authRouter from "./auth";
import notificationsRouter from "./notifications";
import adminMeditationsRouter from "./adminMeditations";
import adminUsersRouter from "./adminUsers";
import adminMarketingEmailsRouter from "./adminMarketingEmails";
import supportRouter from "./support";
import analyticsRouter from "./analytics";
import adminAnalyticsRouter from "./adminAnalytics";
import favoritesRouter from "./favorites";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/auth", authRouter);
router.use("/meditations", meditationsRouter);
router.use("/notifications", notificationsRouter);
router.use("/admin/meditations", adminMeditationsRouter);
router.use("/admin/users", adminUsersRouter);
router.use("/admin/marketing-emails", adminMarketingEmailsRouter);
router.use("/analytics", analyticsRouter);
router.use("/admin/analytics", adminAnalyticsRouter);
router.use("/favorites", favoritesRouter);
// Support handles both the public POST /support intake and the
// owner-only GET /admin/support inbox; mounted at the API root so
// each route owns its own canonical path.
router.use(supportRouter);

export default router;
