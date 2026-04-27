import app from "./app";
import { logger } from "./lib/logger";
import { seedMeditationsIfEmpty } from "./lib/meditationStore";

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

  // Idempotent seed — populates the meditations table on a brand-new
  // deployment, no-op on every subsequent boot. Failure is logged but
  // does not block the server from accepting traffic; the admin
  // endpoints will surface an empty list and the owner can re-seed
  // manually if it ever fails.
  seedMeditationsIfEmpty(logger).catch((err) =>
    logger.error({ err }, "[meditationStore] seed failed at startup"),
  );
});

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
