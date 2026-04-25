import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// React Native's `__DEV__` global is referenced throughout the app.
// jsdom doesn't define it, so polyfill it before any module under test
// imports react-native-web.
(globalThis as unknown as { __DEV__: boolean }).__DEV__ = false;
(globalThis as unknown as { window: Window }).window = globalThis.window;

// Quiet the noisy "useNativeDriver" / "Animated" warnings that fire when
// react-native-web is exercised under jsdom — they are unrelated to the
// behaviours we're asserting on.
const originalWarn = console.warn;
vi.spyOn(console, "warn").mockImplementation((...args: unknown[]) => {
  const first = args[0];
  if (
    typeof first === "string" &&
    (first.includes("useNativeDriver") ||
      first.includes("Animated:") ||
      first.includes("ReactDOMTestUtils"))
  ) {
    return;
  }
  originalWarn(...(args as Parameters<typeof console.warn>));
});
