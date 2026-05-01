import app from "./app";
import { logger } from "./lib/logger";
import {
  invalidateMeditationCache,
  migrateLegacyMeditationIds,
  syncMeditationsFromSeed,
} from "./lib/meditationStore";
import { preWarmMissingDefaultAudio } from "./routes/adminMeditations";
import { backfillEmailConsentDefaults } from "./lib/userConsentBackfill";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

const ELEVENLABS_API_KEY =
  process.env["ELEVEN_API_KEY"] || process.env["ELEVENLABS_API_KEY"] || "";

const server = app.listen(port, () => {
  logger.info({ port }, "Server listening");

  if (!ELEVENLABS_API_KEY) {
    logger.warn(
      "ELEVEN_API_KEY / ELEVENLABS_API_KEY is not set — audio generation will fail",
    );
  } else {
    verifyElevenLabsKey();
  }

  // One-time email-consent default flip (Task #540). Idempotent — a
  // second start with no pre-#540 rows is a cheap SELECT no-op.
  // Failures are logged but never block the server from accepting
  // traffic; the schema default is already TRUE so any new rows are
  // ON regardless.
  void backfillEmailConsentDefaults(logger).catch((err) => {
    logger.error(
      { err },
      "[userConsentBackfill] startup backfill failed — continuing",
    );
  });

  // Bootstrap the meditation library (Task #417):
  //   1. Rewrite legacy short IDs to their new long counterparts in
  //      every column that references meditation IDs (idempotent).
  //   2. Sync the `meditations` table to exactly match the seed list
  //      (insert / update / delete; idempotent — no-ops when stable).
  //   3. Drop the in-memory cache so the next read sees the new rows.
  //   4. Pre-warm shared default-voice MP3s in the background so no
  //      end user ever pays the cold-miss latency. The pre-warm is
  //      gated on "missing only", so a stable boot triggers zero
  //      ElevenLabs calls.
  //
  // Failures are logged but never block the server from accepting
  // traffic; the admin endpoints will still surface what's there.
  void bootstrapMeditationLibrary();
});

async function bootstrapMeditationLibrary(): Promise<void> {
  try {
    await migrateLegacyMeditationIds(logger);
  } catch (err) {
    logger.error(
      { err },
      "[meditationStore] legacy ID migration failed at startup",
    );
    return;
  }

  try {
    await syncMeditationsFromSeed(logger);
    invalidateMeditationCache();
  } catch (err) {
    logger.error({ err }, "[meditationStore] seed sync failed at startup");
    return;
  }

  if (!ELEVENLABS_API_KEY) {
    logger.warn(
      "[meditationStore] skipping default-audio pre-warm — ELEVEN_API_KEY not set",
    );
    return;
  }
  try {
    preWarmMissingDefaultAudio(logger);
  } catch (err) {
    logger.error(
      { err },
      "[meditationStore] default-audio pre-warm kickoff failed",
    );
  }
}

async function verifyElevenLabsKey() {
  try {
    const res = await fetch("https://api.elevenlabs.io/v1/user", {
      headers: { "xi-api-key": ELEVENLABS_API_KEY },
    });
    if (res.ok) {
      logger.info("ElevenLabs API key verified — audio generation ready");
    } else {
      const body = await res.text().catch(() => "");
      logger.warn(
        { status: res.status, body },
        "ElevenLabs API key check failed — audio generation may not work",
      );
    }
  } catch (err) {
    logger.warn({ err }, "ElevenLabs connectivity check failed");
  }
}

server.on("error", (err: NodeJS.ErrnoException) => {
  if (err.code === "EADDRINUSE") {
    logger.error(
      { port },
      "Port is already in use — a previous instance may still be running. " +
        "The workflow manager should restart this process automatically.",
    );
  } else {
    logger.error({ err }, "Server error");
  }
  process.exit(1);
});

function shutdown(signal: string) {
  logger.info({ signal }, "Received shutdown signal — closing server");
  server.close((err) => {
    if (err) {
      logger.error({ err }, "Error during server shutdown");
      process.exit(1);
    }
    logger.info("Server closed cleanly");
    process.exit(0);
  });

  setTimeout(() => {
    logger.warn("Forced shutdown after timeout");
    process.exit(1);
  }, 5000).unref();
}

process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("SIGINT", () => shutdown("SIGINT"));
