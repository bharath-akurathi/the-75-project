// Learn more https://docs.expo.io/guides/customizing-metro
// Skip bundling unused NativeTabs Material Symbols fonts on Android
process.env.EXPO_ROUTER_DISABLE_NATIVE_TABS_MD ??= '1';

const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Add WASM support for SQLite Web
config.resolver.assetExts.push('wasm');

module.exports = config;
