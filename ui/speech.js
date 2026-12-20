/* Pure helpers for voice calls, kept apart from the page so they can be tested: splitting a reply
   into sentences (so speech starts before the whole reply is ready) and a small voice-activity
   detector that decides when the person is talking over the agent (barge-in). */
'use strict';
(function (root) {
  /** Sentences of at most `max` characters, short fragments joined to the one before. */
  function sentences(text, max = 240) {
    const clean = String(text ?? '').replace(/[*_#>`|]/g, '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    const parts = clean.match(/[^.!?…]+(?:[.!?…]+["')\]]*|$)/g) || [clean];
    const out = [];
    for (let p of parts.map((x) => x.trim()).filter(Boolean)) {
      while (p.length > max) {
        const cut = Math.max(p.lastIndexOf(', ', max), p.lastIndexOf(' ', max));
        const at = cut > max / 3 ? cut + 1 : max;
        out.push(p.slice(0, at).trim());
        p = p.slice(at).trim();
      }
      if (out.length && (p.length < 18 || out.at(-1).length < 18) && out.at(-1).length + p.length < max) out[out.length - 1] += ' ' + p;
      else if (p) out.push(p);
    }
    return out;
  }

  // Keep short replies together so the engine can carry intonation across sentences.
  function speechChunks(text, max = 650) {
    const chunks = [];
    for (const sentence of sentences(text, max)) {
      const previous = chunks.at(-1);
      if (previous && previous.length + 1 + sentence.length <= max) {
        chunks[chunks.length - 1] = previous + ' ' + sentence;
      } else chunks.push(sentence);
    }
    return chunks;
  }

  // Summarize each 32 ms microphone frame at 8 kHz, independent of device rate.
  function acousticFrame(frame, rate) {
    const x = new Float32Array(256);
    const step = rate / 8000;
    let energy = 0, crossings = 0, peak = 0;
    for (let i = 0; i < x.length; i++) {
      const start = Math.floor(i * step);
      const stop = Math.max(start + 1, Math.floor((i + 1) * step));
      for (let j = start; j < stop; j++) x[i] += (frame[j] || 0) / (stop - start);
      energy += x[i] ** 2;
      peak = Math.max(peak, Math.abs(x[i]));
      if (i && x[i] * x[i - 1] < 0) crossings++;
    }
    const rms = Math.sqrt(energy / x.length);
    let periodicity = 0;
    if (rms > 0.001) {
      for (let lag = 20; lag <= 112; lag += 2) {
        let dot = 0, power = 0;
        for (let i = lag; i < x.length; i += 2) {
          dot += x[i] * x[i - lag];
          power += x[i] ** 2 + x[i - lag] ** 2;
        }
        periodicity = Math.max(periodicity, 2 * dot / (power || 1));
      }
    }
    return [rms, crossings / 256, periodicity, peak / (rms || 1)];
  }

  function speechFeatures(frames) {
    const mean = frames[0].map((_, i) => frames.reduce((s, f) => s + f[i], 0) / frames.length);
    const spread = mean.map((m, i) => Math.sqrt(frames.reduce((s, f) => s + (f[i] - m) ** 2, 0) / frames.length));
    return [1, mean[1], mean[2], mean[3] / 4, spread[0] / (mean[0] || 1), spread[1], spread[2], spread[3] / 4];
  }

  // Logistic voice detector trained and adapted by scripts/train-call-vad.mjs.
  const callWeights = [-16.661461, -7.814619, 13.009246, 6.996019, 15.2221, 5.358748, 3.354734, 1.629624];
  function callDetector(rate) {
    const window = [];
    return (frame) => {
      if (!frame) { window.length = 0; return false; }
      window.push(acousticFrame(frame, rate));
      if (window.length > 7) window.shift();
      if (window.length < 7 || window.filter(f => f[0] > 0.008).length < 4) return false;
      return speechFeatures(window).reduce((sum, value, i) => sum + value * callWeights[i], 0) > 0;
    };
  }

  // Only compare a microphone interruption with the reply playing at its onset.
  function isPlaybackEcho(transcript, reply) {
    if (!transcript || !reply) return false;
    const words = text => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
    const heard = words(transcript);
    return heard.length >= 4 && (' ' + words(reply).join(' ') + ' ').includes(' ' + heard.join(' ') + ' ');
  }

  // Voice activity: energy above an adaptive noise floor, sustained for `sustainMs`, with short
  // dips forgiven. Nothing fires during the lockout just after playback starts (the first syllables
  // can leak past echo cancellation) or while the agent is not talking or thinking.
  const VAD = { minLevel: 0.02, ratio: 3, playingRatio: 1.6, sustainMs: 350, gapMs: 160, lockoutMs: 180 };
  function vadInit() { return { noise: 0.01, speechMs: 0, gapMs: 0, fired: false }; }
  /**
   * One step. `rms` 0..1, `dt` ms since the last step, `active` true while barge-in is armed
   * (agent speaking or thinking), `playing` true while audio plays, `sinceStart` ms since it started.
   * Returns the next state and whether the person barged in on this step.
   */
  function vadStep(s, { rms, dt, active, playing = false, sinceStart = Infinity }, o = VAD) {
    const n = { ...s };
    const threshold = Math.max(o.minLevel, n.noise * o.ratio) * (playing ? o.playingRatio : 1);
    const loud = rms > threshold;
    if (!loud && (!playing || rms < n.noise)) n.noise = n.noise * 0.95 + rms * 0.05; // Playback leakage must not raise the room noise estimate.
    if (!active || (playing && sinceStart < o.lockoutMs)) return { state: { ...n, speechMs: 0, gapMs: 0, fired: false }, barge: false };
    if (loud) { n.speechMs += dt; n.gapMs = 0; }
    else if (n.speechMs > 0) { n.gapMs += dt; if (n.gapMs > o.gapMs) { n.speechMs = 0; n.gapMs = 0; } }
    const barge = !n.fired && n.speechMs >= o.sustainMs;
    if (barge) n.fired = true;
    return { state: n, barge };
  }
  function shouldDuck(vad) {
    return vad.speechMs >= 90 && vad.gapMs < 90 && !vad.fired;
  }
  // Keep the sound that arrived before onset confirmation. Bound both the ring and each turn.
  function voiceCapture(rate, detect) {
    let vad = vadInit();
    let recent = [];
    let recentSize = 0;
    let audio;
    let duration = 0;
    let silence = 0;
    return {
      get ducking() { return shouldDuck(vad); },
      push(frame, options) {
        const dt = frame.length * 1000 / rate;
        let sum = 0;
        for (const sample of frame) sum += sample * sample;
        const rms = Math.sqrt(sum / frame.length);
        const eligible = options.active && !(options.playing && options.sinceStart < VAD.lockoutMs);
        const speech = !detect || detect(eligible ? frame : null);
        if (audio) {
          if (!options.active) {
            audio = undefined;
            vad = vadInit();
            return;
          }
          audio.push(frame);
          duration += dt;
          silence = speech && rms > Math.max(0.012, vad.noise * 1.8) ? 0 : silence + dt;
          if (silence < (options.pauseMs ?? 750) && duration < 30_000) return;
          const complete = audio;
          audio = undefined;
          vad = vadInit();
          return { audio: complete };
        }
        const step = vadStep(vad, { rms, dt, ...options }, { ...VAD, sustainMs: 220 });
        vad = step.state;
        // Keep excluded playback and inactive audio out of the next transcript.
        if (!eligible) {
          recent = [];
          recentSize = 0;
          return;
        }
        recent.push(frame);
        recentSize += frame.length;
        while (recentSize > rate * 0.65 && recent.length > 1) recentSize -= recent.shift().length;
        if (!step.barge) return;
        if (!speech) {
          // Recheck moving windows until speech arrives, without buffering a noise-only turn.
          vad.fired = false;
          vad.speechMs = 0;
          return;
        }
        audio = recent;
        recent = [];
        recentSize = 0;
        duration = 0;
        silence = 0;
        return { started: true };
      },
    };
  }

  function voiceWav(frames, rate) {
    const bytes = frames.reduce((total, frame) => total + frame.length * 2, 0);
    const wav = new DataView(new ArrayBuffer(44 + bytes));
    const tag = (offset, chars) => [...chars].forEach((c, i) => wav.setUint8(offset + i, c.charCodeAt(0)));
    tag(0, 'RIFF');
    wav.setUint32(4, 36 + bytes, true);
    tag(8, 'WAVEfmt ');
    wav.setUint32(16, 16, true);
    wav.setUint16(20, 1, true);
    wav.setUint16(22, 1, true);
    wav.setUint32(24, rate, true);
    wav.setUint32(28, rate * 2, true);
    wav.setUint16(32, 2, true);
    wav.setUint16(34, 16, true);
    tag(36, 'data');
    wav.setUint32(40, bytes, true);
    let offset = 44;
    for (const frame of frames) {
      for (const sample of frame) {
        wav.setInt16(offset, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
        offset += 2;
      }
    }
    return new Blob([wav.buffer], { type: 'audio/wav' });
  }

  const api = { isPlaybackEcho, callDetector, acousticFrame, speechFeatures, sentences, speechChunks, vadInit, vadStep, shouldDuck, VAD, voiceCapture, voiceWav };
  root.kaizenSpeech = api;
})(typeof window !== 'undefined' ? window : globalThis);
