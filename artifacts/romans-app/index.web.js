// Web entry — bypasses the react-native-track-player playback
// service registration in `index.js`. RNTP's web build pulls in
// `shaka-player`, a heavy DASH/HLS player we don't need: web uses an
// HTMLAudioElement directly inside `MeditationContext`. Metro picks
// this `.web.js` file ahead of `index.js` for the web bundle, so the
// native side keeps its background-service registration while web
// boots straight into expo-router.
require("expo-router/entry");
