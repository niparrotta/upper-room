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

module.exports = config;
