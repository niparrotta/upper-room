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

/**
 * The four reminder-time choices a user can pick on Profile.
 *   • `morning` / `afternoon` / `night` — soft windows; the scheduler
 *     randomizes the minute inside the window so the daily reminder
 *     doesn't feel robotic (Task #511).
 *   • `custom` — a precise time-of-day stored separately as
 *     minutes-from-midnight. The scheduler fires at exactly that
 *     time (Task #586). The copy pool is derived from the hour the
 *     custom time falls in (see `customMinutesToCopyWindow`).
 */
export type ReminderWindow = "morning" | "afternoon" | "night" | "custom";

/** Subset of `ReminderWindow` that has a copy pool of its own.
 *  `custom` reuses one of these three pools — see
 *  `customMinutesToCopyWindow`. */
export type CopyWindow = "morning" | "afternoon" | "night";

export interface NotificationCopy {
  title: string;
  body: string;
}

export interface PickMessageInput {
  /** The pool to draw copy from. `custom` is intentionally excluded —
   *  callers should map it to the derived copy window first via
   *  `customMinutesToCopyWindow`. */
  window: CopyWindow;
  hasOwnVoice: boolean;
  isReactivation: boolean;
  /** The most recently delivered line (any pool). Used to avoid
   *  picking the same one twice in a row. Pass `null` if unknown. */
  lastUsedKey?: string | null;
}

/**
 * Baseline default copy. Always eligible (alongside the window-aware
 * and reactivation variants) so the selector can occasionally land on
 * a calm, generic line — and so the very first reminder for a brand
 * new user always has something safe to fall back on.
 */
export const BASELINE_COPY: NotificationCopy = {
  title: "Time for renewal",
  body: "Take 10 minutes to renew your mind today.",
};

/** Stable key for the baseline copy. Surfaced via `pickMessage` so
 *  callers can persist it as `lastUsedKey` and avoid back-to-back
 *  repeats of the same baseline line. */
export const BASELINE_COPY_KEY = "baseline.0";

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
  // Always make the baseline default available alongside the
  // window-aware variants so the selector can occasionally land on
  // it. Surfaced under a stable, pool-independent key so the
  // "don't repeat the same line back-to-back" guard works across
  // window changes too.
  out.push({ ...BASELINE_COPY, key: BASELINE_COPY_KEY });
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
    // least 3 base lines + the always-included baseline default.
    // Fall back to the baseline so a future copy-pool edit can't
    // crash the scheduler.
    return { copy: BASELINE_COPY, key: BASELINE_COPY_KEY };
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
  sectionTitle: "Notifications & Reminders",
  sectionBody:
    "Daily reminders help you return to peace when life gets noisy.",
  toggleLabelOn: "Reminders on",
  toggleLabelOff: "Reminders off",
  windowSectionTitle: "Reminder time",
  windowSectionBody:
    "Pick when you'd like your daily reminder to arrive.",
  pushSectionTitle: "Push notifications",
  pushStatusAllowed: "Allowed",
  pushStatusNotAllowed: "Not allowed",
  pushStatusNotAsked: "Not yet asked",
  pushHelperAllowed:
    "Romans 12:2 can send you peaceful reminders.",
  pushHelperNotAllowed:
    "Notifications are turned off for Romans 12:2 in your device settings.",
  pushHelperNotAsked:
    "We'll ask the next time you turn reminders on.",
  pushOpenSettings: "Open Settings",
} as const;

/** Human-readable labels for the four reminder windows. Mirrors the
 *  `ReminderWindow` union exported above so the Profile UI can render
 *  the picker without re-stating the hour ranges. The `custom` entry's
 *  range is dynamic (it depends on the user's chosen time) so the
 *  static label here just reads "Custom"; UI code formats the picked
 *  time via `formatReminderClock` and substitutes it in. */
export const REMINDER_WINDOW_LABELS: Record<
  ReminderWindow,
  { title: string; range: string }
> = {
  morning: { title: "Morning", range: "7–10am" },
  afternoon: { title: "Afternoon", range: "12–5pm" },
  night: { title: "Night", range: "8–11pm" },
  custom: { title: "Custom", range: "Pick a time" },
};

/**
 * Map a custom time (in minutes-from-midnight) to the copy pool that
 * naturally fits the time of day. Used so a user who picks 7:15am
 * still gets morning-flavored copy ("A quiet start"), 1:00pm gets the
 * afternoon pool, etc. The boundaries match the named-window ranges
 * where possible and assign edge hours (very early morning / late
 * night) to the closest pool.
 */
export function customMinutesToCopyWindow(minutes: number): CopyWindow {
  // Defensive normalize so out-of-range writes can't surface as a
  // missing pool lookup downstream.
  const safe = Math.max(0, Math.min(1439, Math.floor(minutes)));
  const hour = Math.floor(safe / 60);
  // 5am–11:59am inclusive → morning. Pre-dawn (midnight–4:59am)
  // also rolls into morning so a 4:30am reminder still gets a
  // gentle "begin in stillness" line rather than a wind-down.
  if (hour < 12) return "morning";
  // noon–5:59pm → afternoon.
  if (hour < 18) return "afternoon";
  // 6pm onward → night.
  return "night";
}

/**
 * Format minutes-from-midnight as a short clock string (e.g. "7:15am",
 * "12:00pm"). Pure UI helper — used both on the Profile chip ("Custom
 * 7:15am") and in any future status hint text. Always English; no
 * localization layer.
 */
export function formatReminderClock(minutes: number): string {
  const safe = Math.max(0, Math.min(1439, Math.floor(minutes)));
  const h24 = Math.floor(safe / 60);
  const m = safe % 60;
  const period = h24 >= 12 ? "pm" : "am";
  const h12 = ((h24 + 11) % 12) + 1;
  return `${h12}:${m.toString().padStart(2, "0")}${period}`;
}
