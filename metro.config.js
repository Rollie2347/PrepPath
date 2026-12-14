// Learn more: https://docs.expo.dev/guides/customizing-metro/
const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);
// Self-contained WebView pages (KaTeX renderer, graphing calculator) built by scripts/build-web.mjs.
config.resolver.assetExts.push('html');

module.exports = config;
