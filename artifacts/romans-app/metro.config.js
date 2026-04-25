const { getDefaultConfig } = require("expo/metro-config");
const path = require("path");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

const config = getDefaultConfig(projectRoot);

config.watchFolders = [workspaceRoot];
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, "node_modules"),
  path.resolve(workspaceRoot, "node_modules"),
];

const pnpmScratchPattern = /(^|[\\/])[^\\/]*_tmp_[^\\/]*([\\/]|$)/;
const existingBlockList = config.resolver.blockList;
config.resolver.blockList = existingBlockList
  ? [].concat(existingBlockList, pnpmScratchPattern)
  : pnpmScratchPattern;

module.exports = config;
