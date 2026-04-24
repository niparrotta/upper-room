/**
 * Free Version Storage
 * ────────────────────
 * Tiny AsyncStorage wrapper for the three flags that enforce free-version rules:
 *   • hasRecordedVoice         — whether the user has recorded a voice
 *   • freeVoiceGenerationUsed  — whether the one allowed custom-voice generation
 *                                has already been spent
 *   • generatedAudioRecords    — set of "<meditationId>_<voiceKey>" entries
 *                                marking which meditations have been generated
 *                                for which voice (used to short-circuit duplicate
 *                                generation calls)
 */

import AsyncStorage from "@react-native-async-storage/async-storage";

export const STORAGE_KEY_HAS_RECORDED = "hasRecordedVoice";
export const STORAGE_KEY_FREE_GEN_USED = "freeVoiceGenerationUsed";
export const STORAGE_KEY_GENERATED_RECORDS = "generatedAudioRecords";

export async function getHasRecordedVoice(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(STORAGE_KEY_HAS_RECORDED)) === "true";
  } catch {
    return false;
  }
}

export async function setHasRecordedVoice(value: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY_HAS_RECORDED, value ? "true" : "false");
  } catch {}
}

export async function getFreeVoiceGenerationUsed(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(STORAGE_KEY_FREE_GEN_USED)) === "true";
  } catch {
    return false;
  }
}

export async function setFreeVoiceGenerationUsed(value: boolean): Promise<void> {
  try {
    await AsyncStorage.setItem(STORAGE_KEY_FREE_GEN_USED, value ? "true" : "false");
  } catch {}
}

export function recordKey(meditationId: string, voiceKey: string): string {
  return `${meditationId}_${voiceKey}`;
}

export async function getGeneratedAudioRecords(): Promise<Record<string, true>> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY_GENERATED_RECORDS);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export async function hasGeneratedAudioRecord(
  meditationId: string,
  voiceKey: string
): Promise<boolean> {
  const records = await getGeneratedAudioRecords();
  return records[recordKey(meditationId, voiceKey)] === true;
}

export async function addGeneratedAudioRecord(
  meditationId: string,
  voiceKey: string
): Promise<void> {
  try {
    const records = await getGeneratedAudioRecords();
    records[recordKey(meditationId, voiceKey)] = true;
    await AsyncStorage.setItem(
      STORAGE_KEY_GENERATED_RECORDS,
      JSON.stringify(records)
    );
  } catch {}
}
