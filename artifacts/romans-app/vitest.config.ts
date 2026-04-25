import path from "node:path";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

/**
 * Stub native asset imports (PNG/JPG/etc.) that Metro normally resolves.
 * Vitest runs in jsdom and has no notion of the React Native asset
 * registry, so we replace the asset module with a tiny placeholder.
 */
function nativeAssetStubPlugin(): Plugin {
  const ASSET_RE = /\.(png|jpe?g|gif|svg|webp|bmp|ttf|otf|woff2?)$/;
  // Catches `require("./foo.png")` style calls embedded in JSX/TS files,
  // which Metro normally turns into asset module ids but vite ignores.
  const REQUIRE_ASSET_RE =
    /require\(\s*["']([^"']+\.(?:png|jpe?g|gif|svg|webp|bmp|ttf|otf|woff2?))["']\s*\)/g;
  return {
    name: "native-asset-stub",
    enforce: "pre",
    resolveId(source) {
      if (ASSET_RE.test(source)) {
        return "\0native-asset-stub:" + source;
      }
      return null;
    },
    load(id) {
      if (id.startsWith("\0native-asset-stub:")) {
        return "export default { uri: '' };";
      }
      return null;
    },
    transform(code, id) {
      if (!/\.(tsx?|jsx?)$/.test(id)) return null;
      if (!REQUIRE_ASSET_RE.test(code)) return null;
      REQUIRE_ASSET_RE.lastIndex = 0;
      return {
        code: code.replace(REQUIRE_ASSET_RE, "({ uri: '' })"),
        map: null,
      };
    },
  };
}

export default defineConfig({
  plugins: [nativeAssetStubPlugin()],
  resolve: {
    alias: [
      // Match `react-native` and `react-native/Libraries/...` etc.
      { find: /^react-native$/, replacement: "react-native-web" },
      { find: "@", replacement: path.resolve(__dirname, ".") },
    ],
    conditions: ["workspace", "browser"],
  },
  test: {
    environment: "jsdom",
    globals: false,
    setupFiles: ["./vitest.setup.ts"],
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**", "android/**", "ios/**", ".expo/**"],
    server: {
      deps: {
        // Force ESM transform for these RN-flavoured packages.
        inline: [/react-native-web/],
      },
    },
  },
});
