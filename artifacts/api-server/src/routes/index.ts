import { Router, type IRouter } from "express";
import healthRouter from "./health";
import meditationsRouter from "./meditations";
import authRouter from "./auth";
import notificationsRouter from "./notifications";
import promoCodesRouter from "./promoCodes";
import adminMeditationsRouter from "./adminMeditations";
import adminUsersRouter from "./adminUsers";

const router: IRouter = Router();

router.use(healthRouter);
router.use("/auth", authRouter);
router.use("/meditations", meditationsRouter);
router.use("/notifications", notificationsRouter);
router.use("/promo-codes", promoCodesRouter);
router.use("/admin/meditations", adminMeditationsRouter);
router.use("/admin/users", adminUsersRouter);

export default router;
