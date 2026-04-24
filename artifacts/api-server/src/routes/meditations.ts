import { Router } from "express";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { logger } from "../lib/logger";

const router = Router();

// ElevenLabs default voice IDs
const DEFAULT_VOICES = {
  female: "EXAVITQu4vr4xnSDxMaL", // Sarah - warm female voice
  male: "TxGEqnHWrfWFTfGW9XjX",   // Josh - warm male voice
};

// The 3 free meditations
const MEDITATIONS = [
  {
    id: "peace",
    title: "Peace Guards My Mind",
    scripture: "Psalm 46:10",
    text: "I am still because I know God is with me, I am anxious for nothing, my Father provides everything I need, I lack nothing, and my mind rests in peace. I am still because I know God is with me.",
  },
  {
    id: "forgive",
    title: "I Forgive Everyone",
    scripture: "Mark 11:25",
    text: "I forgive all, I forgive everyone for everything, I release every offense, my heart becomes light and free, and compassion fills me completely. I forgive all and I let it go.",
  },
  {
    id: "anger",
    title: "I Am Slow to Anger",
    scripture: "Proverbs 15:18",
    text: "I am slow to anger, I do not stir up strife, I choose peace, I respond with wisdom, and calmness guides my reactions. I am slow to anger and peace leads me.",
  },
];

// GET /api/meditations — list all meditations
router.get("/", (req, res) => {
  res.json({ meditations: MEDITATIONS });
});

// POST /api/meditations/generate — generate TTS audio for a meditation
// Body: { meditationId, voiceId?, voiceType? }
router.post("/generate", async (req, res) => {
  const { meditationId, voiceId, voiceType = "female" } = req.body;

  const meditation = MEDITATIONS.find((m) => m.id === meditationId);
  if (!meditation) {
    res.status(400).json({ error: "Meditation not found" });
    return;
  }

  const targetVoiceId = voiceId || DEFAULT_VOICES[voiceType as "female" | "male"] || DEFAULT_VOICES.female;

  try {
    const connectors = new ReplitConnectors();

    // ElevenLabs TTS via proxy
    const response = await connectors.proxy(
      "elevenlabs",
      `/v1/text-to-speech/${targetVoiceId}`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text: meditation.text,
          model_id: "eleven_turbo_v2_5",
          voice_settings: {
            stability: 0.75,
            similarity_boost: 0.85,
            style: 0.0,
            use_speaker_boost: true,
          },
        }),
      }
    );

    if (!response.ok) {
      const errText = await response.text();
      req.log.error({ status: response.status, errText }, "ElevenLabs error");
      res.status(502).json({ error: "Voice generation failed", details: errText });
      return;
    }

    // Stream audio back to the client
    const audioBuffer = await response.arrayBuffer();
    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", audioBuffer.byteLength);
    res.send(Buffer.from(audioBuffer));
  } catch (err) {
    req.log.error({ err }, "TTS generation error");
    res.status(500).json({ error: "Internal server error" });
  }
});

// GET /api/meditations/voices — list available ElevenLabs voices
router.get("/voices", async (req, res) => {
  try {
    const connectors = new ReplitConnectors();
    const response = await connectors.proxy("elevenlabs", "/v1/voices", {
      method: "GET",
    });
    const data = await response.json();
    res.json(data);
  } catch (err) {
    req.log.error({ err }, "Failed to fetch voices");
    res.status(500).json({ error: "Failed to fetch voices" });
  }
});

// POST /api/meditations/clone-voice — clone a voice from uploaded audio
// Body: { name, description, files: base64[] }
router.post("/clone-voice", async (req, res) => {
  const { name, description, audioBase64 } = req.body;

  if (!name || !audioBase64) {
    res.status(400).json({ error: "name and audioBase64 are required" });
    return;
  }

  try {
    const connectors = new ReplitConnectors();

    // Build multipart form data
    const boundary = "----FormBoundary" + Date.now().toString(36);
    const audioBuffer = Buffer.from(audioBase64, "base64");

    const parts: Buffer[] = [];
    const nl = "\r\n";

    const addField = (name: string, value: string) => {
      parts.push(
        Buffer.from(
          `--${boundary}${nl}Content-Disposition: form-data; name="${name}"${nl}${nl}${value}${nl}`
        )
      );
    };

    addField("name", name);
    if (description) addField("description", description);

    parts.push(
      Buffer.from(
        `--${boundary}${nl}Content-Disposition: form-data; name="files"; filename="voice_sample.mp3"${nl}Content-Type: audio/mpeg${nl}${nl}`
      )
    );
    parts.push(audioBuffer);
    parts.push(Buffer.from(`${nl}--${boundary}--${nl}`));

    const body = Buffer.concat(parts);

    const response = await connectors.proxy("elevenlabs", "/v1/voices/add", {
      method: "POST",
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": body.length.toString(),
      },
      body,
    });

    if (!response.ok) {
      const errText = await response.text();
      req.log.error({ status: response.status, errText }, "Voice clone error");

      // Detect paid-plan-required error and return a clear message
      if (errText.includes("paid_plan_required") || errText.includes("can_not_use_instant_voice_cloning")) {
        res.status(402).json({
          error: "upgrade_required",
          message: "Voice cloning requires an ElevenLabs paid plan (Starter, $5/mo). Please upgrade your ElevenLabs account at elevenlabs.io, then reconnect and try again.",
        });
        return;
      }

      res.status(502).json({ error: "Voice cloning failed", details: errText });
      return;
    }

    const data = await response.json();
    res.json(data);
  } catch (err) {
    req.log.error({ err }, "Voice clone error");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
