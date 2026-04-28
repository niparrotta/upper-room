import express, { type Express } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";
import {
  JSON_BODY_LIMIT_DEFAULT,
  LARGE_BODY_PATH_PREFIXES,
  RATE_LIMIT_GLOBAL_PER_IP,
} from "./lib/abuseLimits";
import { ipRateLimiter } from "./middlewares/rateLimiter";

const app: Express = express();

// We sit behind Replit's reverse proxy, which terminates TLS and adds
// `X-Forwarded-For` headers carrying the real client IP. Without
// `trust proxy` Express would treat every request as coming from
// 127.0.0.1, which would let a single attacker share one limiter
// bucket with every legitimate user. Trusting one hop is the minimum
// safe value (don't trust arbitrary X-F-F headers from clients).
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());

// Global per-IP rate-limit backstop. Sits before body parsing so a
// flood doesn't even buy the cost of parsing JSON before being shed.
// Per-route stricter limits still apply on top of this.
app.use(ipRateLimiter(RATE_LIMIT_GLOBAL_PER_IP, "global"));

// Default JSON body limit kept tight (256 KB) so a misbehaving / hostile
// client can't tie up the parser with a 50 MB payload on routes that
// only ever receive small JSON. Routes that legitimately need a larger
// body (voice clone audio upload, admin image upload) mount their own
// `express.json({ limit: ... })` middleware locally — see those routes.
//
// Critical: this global parser is SKIPPED on those routes; otherwise it
// would consume the body first and 413 every legitimate large upload
// before the route's own 12 MB parser ever ran.
const defaultJsonParser = express.json({ limit: JSON_BODY_LIMIT_DEFAULT });
const defaultUrlencodedParser = express.urlencoded({
  extended: true,
  limit: JSON_BODY_LIMIT_DEFAULT,
});
function isLargeBodyPath(p: string): boolean {
  for (const prefix of LARGE_BODY_PATH_PREFIXES) {
    if (p === prefix || p.startsWith(prefix + "/")) return true;
    // Admin image-upload sits at /api/admin/meditations/:id/image-upload
    // so we also match the suffix form.
    if (prefix.startsWith("*") && p.endsWith(prefix.slice(1))) return true;
  }
  return false;
}
app.use((req, res, next) => {
  if (isLargeBodyPath(req.path)) return next();
  return defaultJsonParser(req, res, next);
});
app.use((req, res, next) => {
  if (isLargeBodyPath(req.path)) return next();
  return defaultUrlencodedParser(req, res, next);
});

app.use("/api", router);

export default app;
