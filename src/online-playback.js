import { currentTime } from './playback.js';

export function connectYouTube(frame, observe, onReport, onError) {
  const origin = new URL(frame.src).origin;
  const send = (payload) =>
    frame.contentWindow?.postMessage({ type: 'pure-point-youtube-control', ...payload }, origin);
  let ready = false, pending, audio;
  function receive(event) {
    if (event.source !== frame.contentWindow || event.origin !== origin ||
        event.data?.type !== 'pure-point-youtube') return;
    const { event: kind, data } = event.data;
    if (kind === 'ready') {
      ready = true;
      send({ observe, ...pending, audio });
    } else if (kind === 'state' && observe && data) {
      onReport(data, { detectSeek: true });
    } else if (kind === 'error' || kind === 'blocked') onError(kind);
  }
  window.addEventListener('message', receive);
  return {
    apply(playback, seek) {
      pending = { playback, seek };
      audio = undefined;
      if (ready) send(pending);
    },
    setAudio(next) {
      audio = next;
      if (ready) send({ audio });
    },
    close: () => window.removeEventListener('message', receive),
  };
}

export async function connectVimeo(frame, observe, onReport, onError) {
  const { default: Player } = await import('@vimeo/player');
  if (!frame.isConnected) return null;
  const player = new Player(frame);
  let closed = false, ready = false, started = false;
  let playback, position, seeking, seekTimeout, requestedPlaying, requestedMute;
  let audio = {};
  let duration = Infinity;
  const muted = new URL(frame.src).searchParams.get('muted') === '1';
  let state = { time: 0, at: Date.now(), playing: false, volume: 1, muted, rate: 1 };
  const emit = (change, options) => {
    if (closed) return;
    const time = Number.isFinite(change.time) ? change.time : currentTime(state);
    state = { ...state, ...change, time, at: Date.now() };
    onReport(state, options);
  };
  function played() {
    started = true;
    updatePosition();
  }
  const events = {
    play: ({ seconds }) => emit({ time: seconds, playing: true }),
    playing: ({ seconds }) => {
      if (requestedMute) setAudio({ muted: true });
      emit({ time: seconds, playing: true, buffering: false });
      played();
    },
    pause: ({ seconds }) => emit({ time: seconds, playing: false }),
    ended: ({ seconds }) => emit({ time: seconds, playing: false }),
    timeupdate: ({ seconds, duration: length }) => {
      if (length > 0) duration = length;
      emit({ time: seconds });
      if (state.playing) played();
    },
    seeked: ({ seconds }) => emit({ time: seconds }, { seek: true }),
    playbackratechange: ({ playbackRate }) => emit({ rate: playbackRate }),
    bufferstart: () => emit({ buffering: true }),
    bufferend: () => emit({ buffering: false }),
    volumechange({ volume, muted }) {
      if (typeof muted === 'boolean') emit({ volume, muted });
      else player.getMuted().then((muted) => emit({ volume, muted })).catch(() => {});
    },
    error: () => onError('error'),
  };
  for (const [event, listener] of Object.entries(events)) player.on(event, listener);

  function setAudio(next) {
    if (!ready) {
      if (typeof next.muted === 'boolean') audio.muted = next.muted;
      if (Number.isFinite(next.volume)) audio.volume = next.volume;
      return;
    }
    // Never queue audio behind play or seek. An embed can delay the response
    // to either operation until media is buffered or playback is permitted.
    const refresh = (request, field, type) => request.then((value) => {
      if (observe && typeof value === type) emit({ [field]: value });
    }).catch(() => {});
    const changeVolume = Number.isFinite(next.volume) && next.volume !== state.volume;
    if (changeVolume) refresh(player.setVolume(next.volume), 'volume', 'number');
    if (typeof next.muted === 'boolean') requestedMute = next.muted;
    if (typeof next.muted === 'boolean' || (changeVolume && requestedMute))
      refresh(player.setMuted(requestedMute), 'muted', 'boolean');
  }

  function updatePosition() {
    // Seeking before the first play can itself start Vimeo playback. Wait for
    // the requested start and only then catch up to the latest editor time.
    if (!ready || !started || !position || closed || seeking) return;
    const { state: destination, seek } = position;
    position = null;
    const target = Math.min(currentTime(destination), duration);
    const gap = Math.abs(currentTime(state) - target);
    if (gap <= (seek ? 0.03 : 0.45)) return;
    const request = player.setCurrentTime(target);
    seeking = request;
    const complete = () => {
      if (seeking !== request) return;
      clearTimeout(seekTimeout);
      seeking = null;
      updatePosition();
    };
    seekTimeout = setTimeout(complete, 2000);
    request.then((seconds) => {
      if (seeking === request && Number.isFinite(seconds)) emit({ time: seconds });
    }).catch(() => {}).finally(complete);
  }

  function updatePlaying() {
    if (!playback || requestedPlaying === playback.playing) return;
    const wasPlaying = requestedPlaying;
    requestedPlaying = playback.playing;
    if (requestedPlaying) {
      if (state.playing) return;
      player.play().then(played).catch(() => {
        if (!closed && playback.playing && !state.playing) onError('blocked');
      });
    } else if (state.playing || wasPlaying) player.pause().catch(() => {});
  }

  player.ready().then(() => {
    if (closed) return;
    ready = true;
    player.setAutopause(false).catch(() => {});
    setAudio(audio);
    if (playback?.rate !== undefined && playback.rate !== state.rate)
      player.setPlaybackRate(playback.rate).catch(() => {});
    updatePlaying();
    // Some autoplay events can precede the subscription. This check is
    // advisory and cannot delay audio or transport commands.
    player.getPaused().then((paused) => {
      if (!closed && paused === false && !started && !state.playing) {
        emit({ playing: true });
        played();
      }
    }).catch(() => {});
  }).catch(() => {
    if (!closed) onError('error');
  });
  return {
    apply(next, seek) {
      const volume = playback?.volume !== next.volume ? next.volume : undefined;
      const muted = playback?.muted !== next.muted ? next.muted : undefined;
      const rateChanged = playback?.rate !== next.rate && state.rate !== next.rate;
      playback = next;
      if (!observe || seek) position = { state: next, seek: seek || position?.seek };
      if (volume !== undefined || muted !== undefined) setAudio({ volume, muted });
      if (!ready) return;
      if (rateChanged) player.setPlaybackRate(next.rate).catch(() => {});
      updatePlaying();
      updatePosition();
    },
    setAudio,
    close() {
      closed = true;
      clearTimeout(seekTimeout);
      player.destroy().catch(() => {});
    },
  };
}
