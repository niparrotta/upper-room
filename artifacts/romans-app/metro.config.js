const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);

config.watchFolders = [
  path.resolve(workspaceRoot, "lib"),
  path.resolve(workspaceRoot, "node_modules"),
];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];

const pnpmScratchPattern = /(^|[\\/])[^\\/]*_tmp_[^\\/]*([\\/]|$)/;
const dotLocalPattern = /(^|[\\/])\.local([\\/]|$)/;
const existingBlockList = config.resolver.blockList;
const extraBlocks = [pnpmScratchPattern, dotLocalPattern];
config.resolver.blockList = existingBlockList
  ? [].concat(existingBlockList, extraBlocks)
  : extraBlocks;

// On web, redirect every `react-native-track-player` import to a
// lightweight stub. RNTP's web build pulls in `shaka-player`, a
// large DASH/HLS player we never use — web playback goes through
// the HTMLAudioElement path inside `MeditationContext`. The stub
// keeps the static `import "react-native-track-player"` inside
// `services/audioPlayerNative.ts` resolvable on web; every call
// site is already gated on `Platform.OS !== "web"`.
const trackPlayerStub = path.resolve(
  projectRoot,
  "services/trackPlayerStub.web.js",
);
const upstreamResolveRequest = config.resolver.resolveRequest;
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (platform === "web" && moduleName === "react-native-track-player") {
    return { type: "sourceFile", filePath: trackPlayerStub };
  }
  if (typeof upstreamResolveRequest === "function") {
    return upstreamResolveRequest(context, moduleName, platform);
  }
  return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
