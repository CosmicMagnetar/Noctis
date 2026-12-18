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
    if (!loud) n.noise = n.noise * 0.95 + rms * 0.05; // learn the room only when quiet
    if (!active || (playing && sinceStart < o.lockoutMs)) return { state: { ...n, speechMs: 0, gapMs: 0, fired: false }, barge: false };
    if (loud) { n.speechMs += dt + n.gapMs; n.gapMs = 0; }
    else if (n.speechMs > 0) { n.gapMs += dt; if (n.gapMs > o.gapMs) { n.speechMs = 0; n.gapMs = 0; } }
    const barge = !n.fired && n.speechMs >= o.sustainMs;
    if (barge) n.fired = true;
    return { state: n, barge };
  }
  // Keep the sound that arrived before onset confirmation. Bound both the ring and each turn.
  function voiceCapture(rate) {
    let vad = vadInit();
    let recent = [];
    let recentSize = 0;
    let audio;
    let duration = 0;
    let silence = 0;
    return {
      push(frame, options) {
        const dt = frame.length * 1000 / rate;
        let sum = 0;
        for (const sample of frame) sum += sample * sample;
        const rms = Math.sqrt(sum / frame.length);
        if (audio) {
          if (!options.active) {
            audio = undefined;
            vad = vadInit();
            return;
          }
          audio.push(frame);
          duration += dt;
          silence = rms > Math.max(0.012, vad.noise * 1.8) ? 0 : silence + dt;
          if (silence < 750 && duration < 30_000) return;
          const complete = audio;
          audio = undefined;
          vad = vadInit();
          return { audio: complete };
        }
        recent.push(frame);
        recentSize += frame.length;
        while (recentSize > rate * 0.65 && recent.length > 1) recentSize -= recent.shift().length;
        const step = vadStep(vad, { rms, dt, ...options }, { ...VAD, sustainMs: 220 });
        vad = step.state;
        if (!step.barge) return;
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

  const api = { sentences, speechChunks, vadInit, vadStep, VAD, voiceCapture, voiceWav };
  root.kaizenSpeech = api;
})(typeof window !== 'undefined' ? window : globalThis);
