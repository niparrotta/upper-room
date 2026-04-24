# Audio System Test Checklist

Manual test cases for the Romans 12:2 audio & generation architecture.
Run through each case after changes to audio generation or playback logic.

---

## T01 — Default voice does not call ElevenLabs on replay
1. Tap any meditation (female/male voice).
2. Wait for it to generate and play.
3. Stop, then tap the same meditation again.
4. **Expected:** No "Generating missing audio" log line; plays immediately. Console shows "Using saved audio".

---

## T02 — Custom voice generates exactly once
1. Clone your voice on the Profile tab.
2. Go to Library and tap a meditation.
3. Wait for it to generate and play.
4. Stop, then tap the same meditation again.
5. **Expected:** Second tap plays without any generation delay. Console shows "Using saved audio" on second play.

---

## T03 — Restart does not regenerate saved audio
1. Play a meditation until it finishes.
2. Reload / restart the app.
3. Tap the same meditation.
4. **Expected:** Audio plays immediately. Console shows "Using saved audio (file)" or "Using saved audio (localStorage)".

---

## T04 — Mini-player persists while scrolling
1. Start playing any meditation or queue.
2. Scroll the Library list up and down.
3. **Expected:** Mini-player bar remains fixed at the bottom of the screen throughout scrolling, showing track title and controls.

---

## T05 — Queue progress is visible
1. Tap "Play All" or "Loop All".
2. While playing, observe the mini-player.
3. **Expected:** Mini-player shows the current track title and "Next: [next track title]" beneath it.

---

## T06 — Loop Off / Loop One / Loop All cycle correctly
1. Start playing a single meditation or queue.
2. Tap the repeat icon in the mini-player. Observe it cycles: Off → One → All → Off.
3. With Loop One: let the track finish. **Expected:** Same track replays automatically.
4. With Loop All: let the queue finish. **Expected:** Restarts from the first track.
5. With Loop Off: let the queue finish. **Expected:** Playback stops.

---

## T07 — Skip notification when meditation is unavailable
1. Disconnect device from internet (or block the API).
2. Tap "Play All".
3. **Expected:** For each meditation that fails to generate, a toast appears: `"[Title]" was skipped — audio unavailable. Check your connection.`

---

## T08 — Inline error for single-tap failure
1. Disconnect from internet (or block the API).
2. Tap a single meditation card.
3. **Expected:** A red error banner appears below the Library header: "Could not generate audio for '[Title]'. Check your connection and try again."

---

## T09 — Voice change warning shown before switching
1. With a custom voice cloned, go to Profile and tap a default voice card.
2. **Expected:** An alert appears: "Switch Voice? Switching voices means your meditations will regenerate in the new voice next time you play them. Continue?"
3. Dismiss → voice does not change. Confirm → voice changes.

---

## T10 — Stale audio indicator for updated meditations
1. Artificially change a meditation's text in `MeditationContext.tsx` (changing the text changes its hash/textVersion).
2. Restart the app. Previously cached audio for that meditation is purged.
3. Go to Library.
4. **Expected:** The affected meditation card shows an "Updated" badge (orange tag with refresh icon) indicating its audio needs regeneration.

---

## T11 — Batch generation triggered after voice clone
1. Clone a voice on the Profile tab.
2. Observe the Profile screen after cloning completes.
3. **Expected:** A progress bar appears: "Generating '[title]' (1/N)…", cycling through each meditation. Console shows "Queue started: generateMissingAudiosForUser".

---

## Console Log Reference
The following log prefixes should appear for the corresponding events:

| Log prefix | When it appears |
|---|---|
| `[AudioGen] Using saved audio (mem-cache)` | In-memory cache hit |
| `[AudioGen] Using saved audio (file)` | Native file cache hit |
| `[AudioGen] Using saved audio (localStorage)` | Web cache hit |
| `[AudioGen] Generating missing audio via API` | Cache miss — API call made |
| `[AudioGen] Audio saved` | Successful generation saved |
| `[AudioGen] Queue started: generateMissingAudiosForUser` | Batch generation begins |
| `[AudioGen] Queue complete` | Batch generation finished |
| `[AudioGen] Stale audio detected for` | Purged stale files on launch |
| `[Player] Queue started` | Playback queue initiated |
| `[Player] Track ended. Playing next` | Advancing to next in queue |
| `[Player] Track ended. Looping one` | Loop-one mode replaying |
| `[Player] Track ended. Looping queue from start` | Loop-queue wrapping |
| `[Player] Track ended. Queue complete.` | Queue finished, playback stops |
| `[Player] Skipping` | Track skipped due to audio failure |
| `[Player] Playback stopped` | User or system stopped playback |
| `[Player] Loop mode changed` | Loop mode toggled |
