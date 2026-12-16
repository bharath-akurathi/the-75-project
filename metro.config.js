// Learn more https://docs.expo.dev/guides/customizing-metro
// Skip bundling unused NativeTabs Material Symbols fonts on Android
process.env.EXPO_ROUTER_DISABLE_NATIVE_TABS_MD ??= '1';

const { getDefaultConfig } = require('expo/metro-config');

/** @type {import('expo/metro-config').MetroConfig} */
const config = getDefaultConfig(__dirname);

// Add 'wasm' to asset extensions for expo-sqlite web support
config.resolver.assetExts.push('wasm');

module.exports = config;
