/**
 * Notification copy module
 * ────────────────────────
 * Source of truth for every English string the smart-reminder system
 * shows the user — the pools the scheduler picks from, the in-app
 * permission prompt copy, and the Profile section copy. All English;
 * no localization layer.
 *
 * Three time-of-day pools, plus a separate "reactivation" pool used
 * after the user has missed 3+ consecutive days. Inside each pool
 * three personalization variants:
 *   • `base`     — always eligible (works for everyone).
 *   • `ownVoice` — only eligible when the user has saved a custom
 *                  voice (`customVoiceId` is set).
 *   • `noVoice`  — only eligible when the user has NOT saved a
 *                  custom voice yet, gently surfacing the "create
 *                  your voice" upsell.
 *
 * `pickMessage` picks at random from the eligible variants but avoids
 * repeating the most recently selected line, so back-to-back reminders
 * never feel canned.
 */

export type ReminderWindow = "morning" | "afternoon" | "night";

export interface NotificationCopy {
  title: string;
  body: string;
}

export interface PickMessageInput {
  window: ReminderWindow;
  hasOwnVoice: boolean;
  isReactivation: boolean;
  /** The most recently delivered line (any pool). Used to avoid
   *  picking the same one twice in a row. Pass `null` if unknown. */
  lastUsedKey?: string | null;
}

export interface PickMessageResult {
  copy: NotificationCopy;
  /** Stable identifier for the chosen line. Persist this and pass it
   *  back as `lastUsedKey` on the next call so we don't repeat. */
  key: string;
}

interface CopyPool {
  base: NotificationCopy[];
  ownVoice: NotificationCopy[];
  noVoice: NotificationCopy[];
}

// ─── Pools ─────────────────────────────────────────────────────────────────

const MORNING: CopyPool = {
  base: [
    {
      title: "A quiet start",
      body: "Renew your mind before the day gets loud.",
    },
    {
      title: "Good morning",
      body: "Take a few minutes to ground yourself in peace.",
    },
    {
      title: "Begin in stillness",
      body: "One meditation now sets the tone for everything after.",
    },
  ],
  ownVoice: [
    {
      title: "Your voice is waiting",
      body: "Hear yourself speak peace over your morning.",
    },
  ],
  noVoice: [
    {
      title: "Try your own voice",
      body: "Record a short sample and meditate in your own voice today.",
    },
  ],
};

const AFTERNOON: CopyPool = {
  base: [
    {
      title: "A quiet pause",
      body: "Step away from the noise for a moment.",
    },
    {
      title: "Reset your afternoon",
      body: "A few minutes of stillness can change the rest of your day.",
    },
    {
      title: "Breathe and return",
      body: "Renew your mind — peace is one tap away.",
    },
  ],
  ownVoice: [
    {
      title: "Your voice, your peace",
      body: "Let your own words guide you back to center.",
    },
  ],
  noVoice: [
    {
      title: "Make it personal",
      body: "Record your voice and hear scripture in your own words.",
    },
  ],
};

const NIGHT: CopyPool = {
  base: [
    {
      title: "Wind down",
      body: "End the day with a quiet meditation.",
    },
    {
      title: "Rest your mind",
      body: "Let go of today and rest in peace.",
    },
    {
      title: "A peaceful close",
      body: "A few minutes of stillness before sleep.",
    },
  ],
  ownVoice: [
    {
      title: "Your voice, your rest",
      body: "Hear your own voice speak peace before bed.",
    },
  ],
  noVoice: [
    {
      title: "Try your own voice tonight",
      body: "Record once and meditate in your own voice from then on.",
    },
  ],
};

const REACTIVATION: CopyPool = {
  base: [
    {
      title: "We've missed you",
      body: "Your peace is still here — return when you're ready.",
    },
    {
      title: "Come back to peace",
      body: "A few minutes of stillness is waiting for you.",
    },
    {
      title: "It's been a few days",
      body: "Renew your mind — we'll meet you wherever you are.",
    },
  ],
  ownVoice: [
    {
      title: "Your voice is still here",
      body: "Pick up where you left off — your meditation is ready.",
    },
  ],
  noVoice: [
    {
      title: "Try meditating in your own voice",
      body: "It only takes a moment to set up — and it changes everything.",
    },
  ],
};

const POOLS: Record<
  "morning" | "afternoon" | "night" | "reactivation",
  CopyPool
> = {
  morning: MORNING,
  afternoon: AFTERNOON,
  night: NIGHT,
  reactivation: REACTIVATION,
};

// ─── Selector ──────────────────────────────────────────────────────────────

interface KeyedCopy extends NotificationCopy {
  key: string;
}

/**
 * Build the eligible candidate list for the given input. Always
 * includes the pool's base lines; only includes the personalization
 * lines when they apply. We over-weight the base pool by its natural
 * size (3 vs 1 personalization line), so a custom-voice / no-voice
 * line surfaces "occasionally" rather than dominating — exactly the
 * "occasionally includes" wording from the task.
 */
function buildCandidates(input: PickMessageInput): KeyedCopy[] {
  const pool = input.isReactivation
    ? POOLS.reactivation
    : POOLS[input.window];
  const poolName = input.isReactivation ? "reactivation" : input.window;
  const out: KeyedCopy[] = pool.base.map((c, i) => ({
    ...c,
    key: `${poolName}.base.${i}`,
  }));
  if (input.hasOwnVoice) {
    pool.ownVoice.forEach((c, i) => {
      out.push({ ...c, key: `${poolName}.own.${i}` });
    });
  } else {
    pool.noVoice.forEach((c, i) => {
      out.push({ ...c, key: `${poolName}.no.${i}` });
    });
  }
  return out;
}

/**
 * Pick a notification line for the given window / personalization /
 * reactivation state. Avoids repeating `lastUsedKey` when there's at
 * least one alternative — when the pool has a single eligible entry
 * we just return it (with no "avoid" filter) so callers don't end up
 * with an empty result.
 */
export function pickMessage(input: PickMessageInput): PickMessageResult {
  const candidates = buildCandidates(input);
  if (candidates.length === 0) {
    // Defensive — should never happen because every pool has at
    // least 3 base lines. Fall back to a calm generic line so a
    // future copy-pool edit can't crash the scheduler.
    const fallback: NotificationCopy = {
      title: "Renew your mind",
      body: "A few minutes of peace is waiting for you.",
    };
    return { copy: fallback, key: "fallback.0" };
  }
  const pool =
    candidates.length > 1 && input.lastUsedKey
      ? candidates.filter((c) => c.key !== input.lastUsedKey)
      : candidates;
  const choice = pool[Math.floor(Math.random() * pool.length)];
  return {
    copy: { title: choice.title, body: choice.body },
    key: choice.key,
  };
}

// ─── UI strings ────────────────────────────────────────────────────────────

export const PROMPT_COPY = {
  title: "Want a gentle reminder to renew your mind each day?",
  body: "We'll send one peaceful note when you haven't listened — never more than once a day.",
  enable: "Enable reminders",
  later: "Maybe later",
} as const;

export const PROFILE_REMINDERS_COPY = {
  sectionTitle: "Daily reminders",
  sectionBody:
    "Daily reminders help you return to peace when life gets noisy.",
  toggleLabelOn: "Reminders on",
  toggleLabelOff: "Reminders off",
} as const;
