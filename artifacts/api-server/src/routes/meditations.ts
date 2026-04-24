import { Router } from "express";
import { logger } from "../lib/logger";

const router = Router();

const ELEVENLABS_API_KEY = process.env.ELEVEN_API_KEY || process.env.ELEVENLABS_API_KEY || "";
const ELEVENLABS_BASE = "https://api.elevenlabs.io";

// ElevenLabs default voice IDs
const DEFAULT_VOICES = {
  female: "EXAVITQu4vr4xnSDxMaL", // Sarah - warm female voice
  male: "TxGEqnHWrfWFTfGW9XjX",   // Josh - warm male voice
};

// Meditations
const MEDITATIONS = [
  {
    id: "peace",
    title: "Peace Guards My Mind",
    scripture: "Psalm 46:10",
    text: "I am still because God is with me. I am anxious for nothing. My Father provides everything I need. I lack nothing. and my mind rests in peace.",
    category: "Peace",
  },
  {
    id: "perfect-love",
    title: "Perfect Love Casts Out Fear",
    scripture: "1 John 4:18",
    text: "There is no fear in perfect love. because perfect love casts out all my fear. and I live fearless because I am in perfect love. free from torment and fear. There is no fear in perfect love because perfect love casts out all my fear.",
    category: "Anxiety",
  },
  {
    id: "yesterday",
    title: "Yesterday Is Gone",
    scripture: "2 Peter 3:8",
    text: "One day with the Lord is as a thousand years. and a thousand years are as one day. so yesterday is gone. I forgive and forget. and I walk forward in peace. Yesterday is gone and I forgive and forget.",
    category: "Grief",
  },
  {
    id: "strength",
    title: "Strength in Christ",
    scripture: "Philippians 4:13",
    text: "I have strength in Christ. because Jesus has suffered through every tribulation for me. conquered the darkness for me. and strengthens me from within. so I do not break. I do not quit. I have strength in Christ.",
    category: "Confidence",
  },
];

// GET /api/meditations — list all meditations
router.get("/", (req, res) => {
  res.json({ meditations: MEDITATIONS });
});

// POST /api/meditations/generate — generate TTS audio for a meditation
router.post("/generate", async (req, res) => {
  const { meditationId, voiceId, voiceType = "female" } = req.body;

  const meditation = MEDITATIONS.find((m) => m.id === meditationId);
  if (!meditation) {
    res.status(400).json({ error: "Meditation not found" });
    return;
  }

  const targetVoiceId =
    voiceId || DEFAULT_VOICES[voiceType as "female" | "male"] || DEFAULT_VOICES.female;

  try {
    const response = await fetch(
      `${ELEVENLABS_BASE}/v1/text-to-speech/${targetVoiceId}`,
      {
        method: "POST",
        headers: {
          "xi-api-key": ELEVENLABS_API_KEY,
          "Content-Type": "application/json",
          Accept: "audio/mpeg",
        },
        body: JSON.stringify({
          text: meditation.text,
          model_id: "eleven_multilingual_v2",
          voice_settings: {
            stability: 0.65,
            similarity_boost: 0.90,
            style: 0.1,
            use_speaker_boost: true,
          },
        }),
      }
    );

    if (!response.ok) {
      const errText = await response.text();
      req.log.error({ status: response.status, errText }, "ElevenLabs TTS error");
      res.status(502).json({ error: "Voice generation failed", details: errText });
      return;
    }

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
    const response = await fetch(`${ELEVENLABS_BASE}/v1/voices`, {
      headers: { "xi-api-key": ELEVENLABS_API_KEY },
    });
    const data = await response.json();
    res.json(data);
  } catch (err) {
    req.log.error({ err }, "Failed to fetch voices");
    res.status(500).json({ error: "Failed to fetch voices" });
  }
});

// POST /api/meditations/clone-voice — clone a voice from uploaded audio
router.post("/clone-voice", async (req, res) => {
  const { name, description, audioBase64 } = req.body;

  if (!name || !audioBase64) {
    res.status(400).json({ error: "name and audioBase64 are required" });
    return;
  }

  try {
    const boundary = "----FormBoundary" + Date.now().toString(36);
    const audioBuffer = Buffer.from(audioBase64, "base64");

    const parts: Buffer[] = [];
    const nl = "\r\n";

    const addField = (fieldName: string, value: string) => {
      parts.push(
        Buffer.from(
          `--${boundary}${nl}Content-Disposition: form-data; name="${fieldName}"${nl}${nl}${value}${nl}`
        )
      );
    };

    addField("name", name);
    if (description) addField("description", description);

    parts.push(
      Buffer.from(
        `--${boundary}${nl}Content-Disposition: form-data; name="files"; filename="voice_sample.webm"${nl}Content-Type: audio/webm${nl}${nl}`
      )
    );
    parts.push(audioBuffer);
    parts.push(Buffer.from(`${nl}--${boundary}--${nl}`));

    const body = Buffer.concat(parts);

    const response = await fetch(`${ELEVENLABS_BASE}/v1/voices/add`, {
      method: "POST",
      headers: {
        "xi-api-key": ELEVENLABS_API_KEY,
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": body.length.toString(),
      },
      body,
    });

    if (!response.ok) {
      const errText = await response.text();
      req.log.error({ status: response.status, errText }, "Voice clone error");

      if (errText.includes("paid_plan_required") || errText.includes("can_not_use_instant_voice_cloning")) {
        res.status(402).json({
          error: "upgrade_required",
          message: "Voice cloning requires an ElevenLabs paid plan.",
        });
        return;
      }

      if (errText.includes("voice_limit_reached")) {
        res.status(402).json({
          error: "voice_limit_reached",
          message: "You've reached your ElevenLabs voice limit. Please delete some voices at elevenlabs.io/app/voice-lab and try again.",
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

// DELETE /api/meditations/voice/:voiceId — delete a cloned voice
router.delete("/voice/:voiceId", async (req, res) => {
  const { voiceId } = req.params;
  if (!voiceId) {
    res.status(400).json({ error: "voiceId is required" });
    return;
  }
  try {
    const response = await fetch(`${ELEVENLABS_BASE}/v1/voices/${voiceId}`, {
      method: "DELETE",
      headers: { "xi-api-key": ELEVENLABS_API_KEY },
    });
    if (!response.ok) {
      const errText = await response.text();
      req.log.error({ status: response.status, errText }, "Voice delete error");
      res.status(502).json({ error: "Failed to delete voice" });
      return;
    }
    res.json({ success: true });
  } catch (err) {
    req.log.error({ err }, "Voice delete error");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
