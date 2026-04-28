/**
 * Empty stub returned by Metro for any web import of
 * `react-native-track-player`. The native track-player has no place
 * on the web bundle (its web entry pulls in `shaka-player`, a heavy
 * DASH/HLS player we don't need) — every call site in our code is
 * already gated on `Platform.OS !== "web"`. This stub exists only so
 * the bundler has *something* to resolve to.
 *
 * The shape mirrors the public surface we touch in
 * `services/audioPlayerNative.ts`: `default` (TrackPlayer) plus the
 * named enums (`Event`, `RepeatMode`, `State`, `IOSCategory`,
 * `IOSCategoryOptions`, `Capability`, `AppKilledPlaybackBehavior`).
 * The web-side `audioPlayerNative.web.ts` short-circuits before any
 * of these fields are read, but providing them keeps Babel / Metro
 * happy when the static `import` in the native file is parsed.
 */
const noop = () => {};
const asyncNoop = async () => {};
const TrackPlayer = {
  setupPlayer: asyncNoop,
  updateOptions: asyncNoop,
  registerPlaybackService: noop,
  reset: asyncNoop,
  add: asyncNoop,
  remove: asyncNoop,
  skip: asyncNoop,
  skipToNext: asyncNoop,
  skipToPrevious: asyncNoop,
  play: asyncNoop,
  pause: asyncNoop,
  stop: asyncNoop,
  seekTo: asyncNoop,
  setRepeatMode: asyncNoop,
  getQueue: async () => [],
  getActiveTrack: async () => null,
  getActiveTrackIndex: async () => -1,
  getProgress: async () => ({ position: 0, duration: 0, buffered: 0 }),
  getPlaybackState: async () => ({ state: "none" }),
  addEventListener: () => ({ remove: noop }),
};

const enumPassthrough = new Proxy({}, { get: () => undefined });

module.exports = TrackPlayer;
module.exports.default = TrackPlayer;
module.exports.Event = enumPassthrough;
module.exports.RepeatMode = enumPassthrough;
module.exports.State = enumPassthrough;
module.exports.IOSCategory = enumPassthrough;
module.exports.IOSCategoryMode = enumPassthrough;
module.exports.IOSCategoryOptions = enumPassthrough;
module.exports.Capability = enumPassthrough;
module.exports.AppKilledPlaybackBehavior = enumPassthrough;
