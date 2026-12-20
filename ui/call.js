/* Voice calls: ring a worker, speak, and it answers about its own work in its own voice. Speech goes
   in through the browser's recognition or Noctis's transcriber, and comes out through Noctis's voice
   engines (Kokoro, Chatterbox, or a hosted one; see src/core/tts.ts) in conversational phrases, or the
   system voices when none is set up; typing works too. The microphone stays open with echo
   cancellation so talking over the agent stops it (barge-in). The face is the same character as at the desk, with mouth shapes in time
   with the speech. What is said is never stored: it lives for the call. */
'use strict';
(() => {
  if (document.documentElement.dataset.voiceCalls !== 'true') return;
  const $ = (id) => document.getElementById(id);
  const api = (...a) => window.kaizenTeam.api(...a);
  const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  const S = window.kaizenSpeech;
  const FACE = { rest: 0, half: 1, open: 2, blink: 3, think: 4, smile: 5 };
  // A voice per character: system voices by name where they exist, then pitch and pace.
  const VOICE = {
    kai: { names: ['Aman', 'Rishi', 'Evan', 'Aaron', 'Alex', 'Daniel', 'David'], pitch: 1.02, rate: 0.98 },
    claude: { names: ['Ava', 'Samantha', 'Serena', 'Zira', 'Aria'], pitch: 0.98, rate: 0.98 },
    codex: { names: ['Daniel', 'Tom', 'Oliver', 'Mark', 'Guy'], pitch: 0.86, rate: 1.04 },
    opencode: { names: ['Karen', 'Zoe', 'Tessa', 'Jenny'], pitch: 1.16, rate: 1.12 },
    hermes: { names: ['Rishi', 'Nathan', 'Fred', 'Ryan'], pitch: 1.06, rate: 1.18 },
    gemini: { names: ['Moira', 'Allison', 'Fiona', 'Sonia'], pitch: 1.22, rate: 1.04 },
    other: { names: ['Gordon', 'Lee', 'Arthur', 'George'], pitch: 0.94, rate: 0.92 },
  };
  let call = null; // { id, name, char, plan, history, state, muted, seconds }
  let mic = null;
  let mouthTimer = 0;
  let blinkTimer = 0;
  let clock = 0;
  let stt = 'none';
  let back = null;

  function build() {
    if ($('call')) return;
    const d = document.createElement('div');
    d.id = 'call';
    d.className = 'call';
    d.hidden = true;
    d.setAttribute('role', 'dialog');
    d.setAttribute('aria-modal', 'true');
    d.setAttribute('aria-labelledby', 'c-name');
    d.innerHTML = `<div class="c-back"></div>
      <div class="c-heading">Noctis <span>Voice call</span></div>
      <div class="c-stage"><div class="c-ring"></div><div class="c-portrait" id="c-portrait" aria-hidden="true"></div></div>
      <div class="c-info"><h2 id="c-name"></h2><p id="c-task"></p><p class="c-state" id="c-state" role="status"></p>
        <canvas id="c-wave" width="480" height="48" aria-hidden="true"></canvas></div>
      <section class="c-transcript"><h3>Transcript</h3><div class="c-caps" id="c-caps" aria-live="polite"></div></section>
      <div class="c-voice-setup">
        <button type="button" class="btn" id="c-pause" aria-pressed="false">Longer pauses</button>
        <button type="button" class="btn" id="c-draft" hidden>Continue in Chat</button>
        <button type="button" class="btn" id="c-retry-mic" hidden>Retry microphone</button>
        <button type="button" class="btn" id="c-voice-setup" hidden>Set up call microphone</button>
      </div>
      <form class="c-type" id="c-type" autocomplete="off"><input id="c-input" maxlength="2000" aria-label="Type instead of speaking" placeholder="Or type here"><button class="c-btn small" aria-label="Send"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 16V4M5 9l5-5 5 5"/></svg></button></form>
      <div class="c-bar">
        <button type="button" class="c-btn" id="c-mute" aria-pressed="false" aria-label="Mute microphone"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="7" y="2.5" width="6" height="10" rx="3"/><path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5"/><path class="slash" d="M3 3l14 14"/></svg><span>Mute</span></button>
        <button type="button" class="c-btn end" id="c-end" aria-label="End call"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M2.5 12.2c4.4-4.6 10.600-4.600 15 0l-1.900 2.100-3.300-1.200-.3-2.200a8 8 0 0 0-4 0l-.3 2.200-3.300 1.200z"/></svg><span>End</span></button>
        <button type="button" class="c-btn" id="c-panel" aria-label="Open its work panel"><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="3.500" width="14" height="13" rx="2"/><path d="M6 8h8M6 12h5"/></svg><span>Work</span></button>
      </div>`;
    document.body.append(d);
    $('c-pause').addEventListener('click', () => {
      call.longPause = !call.longPause;
      $('c-pause').setAttribute('aria-pressed', String(call.longPause));
    });
    $('c-draft').addEventListener('click', () => {
      const request = $('c-input').value.trim() || call.lastRequest;
      if (!request) return;
      const draft = $('composer-input').value;
      close();
      window.kaizen.compose(draft ? draft + '\n\n' + request : request);
    });
    $('c-input').addEventListener('input', () => {
      $('c-draft').hidden = !($('c-input').value.trim() || call.lastRequest);
    });
    $('c-end').addEventListener('click', close);
    $('c-voice-setup').addEventListener('click', () => { close(); window.kaizen?.openVoiceSettings(); });
    $('c-mute').addEventListener('click', () => setMuted(!call.muted));
    $('c-retry-mic').addEventListener('click', async () => {
      const mine = call;
      if (!mine || mine.muted) return;
      $('c-retry-mic').hidden = true;
      mine.micError = '';
      mine.lastInputNote = '';
      mine.noSr = false;
      mine.missedSpeech = 0;
      setState('connecting');
      try { await mine.audio?.resume(); } catch { /* unavailable context is handled by listen */ }
      await openEar();
      if (call === mine && mine.state === 'connecting') listen();
    });
    $('c-panel').addEventListener('click', () => { const id = call.id; close(); window.kaizen.setView('team'); window.kaizenOffice.open(id); });
    $('c-type').addEventListener('submit', (e) => { e.preventDefault(); const t = $('c-input').value.trim(); if (t) { $('c-input').value = ''; heard(t); } });
    d.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') close();
      if (e.key === 'Tab') trap(e);
    });
  }
  function trap(e) {
    const f = [...$('call').querySelectorAll('button,input')].filter((x) => !x.disabled && x.offsetParent);
    if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
  }

  // ---------- the face ----------
  function face(name) {
    const i = FACE[name];
    const portrait = $('c-portrait');
    if (call?.char !== 'kai' && window.kaizenFace) {
      window.kaizenFace.paint(portrait, call?.char, { expr: { half: 'speakSoft', open: 'speak', blink: 'blink', think: 'think', smile: 'happy' }[name] || 'idle', bust: true });
      return;
    }
    portrait.replaceChildren();
    portrait.removeAttribute('data-face-key');
    const s = portrait.style;
    s.setProperty('--col', String(i % 3));
    s.setProperty('--row', String(Math.floor(i / 3)));
  }
  function drawWave(samples) {
    const canvas = $('c-wave');
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = '#efbd78';
    for (let i = 0; i < 60; i++) {
      const height = samples ? Math.min(46, 4 + Math.abs(samples[i * 4]) * 180) : 4;
      ctx.fillRect(i * 8, 24 - height / 2, 4, height);
    }
  }
  function setState(s) {
    if (!call) return;
    call.state = s;
    drawWave();
    $('c-pause').hidden = call.preview || !(call.ear?.buffered || (stt !== 'none' && (!SR || call.noSr)));
    call.stateAt = performance.now();
    $('call').dataset.state = s;
    // The 3D office moves the caller's mouth while they speak.
    document.dispatchEvent(new CustomEvent('kz:call', { detail: { who: call.id, state: s } }));
    $('c-state').textContent = call.preview
      ? (s === 'speaking' ? 'Playing voice preview' : s === 'ringing' ? 'Preparing voice preview…' : 'Voice preview complete')
      : { ringing: 'Calling…', connecting: 'Connecting microphone…', listening: call.ear?.stream || (SR && !call.noSr) ? 'Listening' : 'Connecting microphone…', thinking: 'Thinking…', transcribing: 'Transcribing…', speaking: call.ear?.stream && canRecognize() ? 'Speaking · talk to interrupt' : call.muted && !call.lastInputNote ? 'Speaking · microphone muted' : 'Speaking · microphone unavailable', idle: call.lastInputNote ? 'Microphone unavailable · type to continue' : call.muted ? 'Microphone muted · you can still type' : 'Type to continue' }[s] || '';
    clearInterval(mouthTimer);
    if (s === 'thinking') face('think');
    else if (s === 'speaking') face('rest');
    else face(s === 'ringing' && call.char !== 'kai' ? 'smile' : 'rest');
  }
  function blinking() {
    clearTimeout(blinkTimer);
    blinkTimer = setTimeout(() => {
      if (!call) return;
      if (!reduce.matches && (call.state === 'listening' || call.state === 'idle')) {
        const mine = call;
        const state = call.state;
        face('blink');
        setTimeout(() => { if (call === mine && call.state === state) face('rest'); }, 120);
      }
      blinking();
    }, 2300 + Math.random() * 3200);
  }
  function caption(who, text, cls = '') {
    const p = document.createElement('p');
    p.className = who === 'you' ? 'you' : who === 'note' ? 'note' : 'them';
    if (cls) p.classList.add(cls);
    p.textContent = text;
    $('c-caps').append(p);
    while ($('c-caps').children.length > 12) $('c-caps').firstChild.remove();
    $('c-caps').scrollTop = $('c-caps').scrollHeight;
    return p;
  }

  // ---------- speech out ----------
  const installedVoices = () => (window.speechSynthesis?.getVoices() || []).filter((voice) => voice.localService);
  const kaiRate = (c) => c?.char === 'kai' ? c.voiceProfile?.speed ?? 1 : 1;
  function voiceFor(char, preferred) {
    const all = installedVoices();
    if (preferred) {
      const match = all.find((voice) => voice.voiceURI === preferred);
      if (match) return match;
    }
    const lang = (navigator.language || 'en').slice(0, 2);
    const mine = all.filter((v) => v.lang.startsWith(lang));
    const candidates = mine.length ? mine : all.filter((v) => v.lang.startsWith('en'));
    const pool = candidates.length ? candidates : all;
    const want = VOICE[char] || VOICE.other;
    const expressive = pool.find((v) => want.names.some((name) => v.name.includes(name)) && /enhanced|premium|natural|neural/i.test(v.name));
    if (expressive) return expressive;
    const natural = pool.find((v) => /enhanced|premium|natural|neural/i.test(v.name));
    if (natural) return natural;
    for (const n of want.names) { const v = pool.find((x) => x.name.includes(n)); if (v) return v; }
    return pool.find((voice) => voice.default) || pool[0];
  }
  // One sentence through the system voice; resolves when it is over or stopped.
  function sayBrowser(line, signal) {
    return new Promise((done) => {
      if (!window.speechSynthesis || !line || signal.aborted) return done();
      const mine = call;
      const u = new SpeechSynthesisUtterance(line);
      const v = VOICE[call.char] || VOICE.other;
      u.voice = voiceFor(call.char, call.char === 'kai' ? mine.voiceProfile?.voice : '') || null;
      if (!u.voice) {
        caption('note', 'No installed system voice is available in this window.');
        return done();
      }
      u.lang = u.voice.lang;
      u.pitch = 1 + (v.pitch - 1) * 0.25;
      u.rate = v.rate * kaiRate(mine);
      let over = false;
      const end = () => { if (over) return; over = true; clearTimeout(guard); signal.removeEventListener('abort', stop); u.onstart = u.onend = u.onerror = u.onboundary = null; if (call === mine) face('rest'); done(); };
      // Some systems never report the end of speech; do not leave the call hanging.
      const guard = setTimeout(() => { speechSynthesis.cancel(); end(); }, 4000 + line.length * 110);
      u.onend = u.onerror = end;
      u.onstart = () => { if (call && !signal.aborted) call.playStart = performance.now(); };
      const stop = () => { speechSynthesis.cancel(); end(); };
      u.onboundary = () => {
        if (reduce.matches || signal.aborted) return;
        face('open');
        clearTimeout(mouthTimer);
        mouthTimer = setTimeout(() => face('rest'), 95);
      };
      signal.addEventListener('abort', stop, { once: true });
      speechSynthesis.speak(u);
    });
  }
  // One phrase of engine audio; resolves when it has played or was stopped.
  function playBlob(blob, signal) {
    return new Promise((done) => {
      if (signal.aborted) return done(false);
      const mine = call;
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      mine.playback = audio;
      audio.playbackRate = kaiRate(mine);
      const context = call.audio;
      let source;
      let over = false;
      const finish = (played) => {
        if (over) return;
        over = true;
        clearTimeout(guard);
        clearInterval(mouthTimer);
        signal.removeEventListener('abort', stop);
        source?.disconnect();
        audio.onplaying = audio.onended = audio.onerror = null;
        audio.pause();
        if (mine.playback === audio) mine.playback = null;
        URL.revokeObjectURL(url);
        if (call === mine) face('rest');
        done(played);
      };
      const stop = () => finish(false);
      const guard = setTimeout(stop, 90000);
      audio.onended = () => finish(true);
      audio.onerror = stop;
      signal.addEventListener('abort', stop, { once: true });
      if (context?.state === 'running' && !reduce.matches) {
        const analyser = context.createAnalyser();
        analyser.fftSize = 256;
        const samples = new Float32Array(analyser.fftSize);
        source = context.createMediaElementSource(audio);
        source.connect(analyser).connect(context.destination);
        audio.onplaying = () => {
          if (call !== mine || signal.aborted) return;
          mine.playStart = performance.now();
          clearInterval(mouthTimer);
          mouthTimer = setInterval(() => {
            analyser.getFloatTimeDomainData(samples);
            drawWave(samples);
            let energy = 0;
            for (const sample of samples) energy += sample * sample;
            const rms = Math.sqrt(energy / samples.length);
            face(rms > 0.11 ? 'open' : rms > 0.022 ? 'half' : 'rest');
          }, 55);
        };
      } else audio.onplaying = () => { if (call === mine && !signal.aborted) mine.playStart = performance.now(); };
      audio.play().catch(stop);
    });
  }
  function voiceLine(text, signal) {
    const mine = call;
    if (mine.tts !== 'server') return Promise.resolve(null);
    return api('/api/voice/speak', { method: 'POST', raw: true, signal, body: JSON.stringify({ text, voice: call.char, status: call.status || '' }) })
      .then((r) => { if (r.status === 501 && call === mine && !signal.aborted && !mine.preview) mine.tts = 'browser'; return r.ok ? r.blob() : null; })
      .catch(() => null);
  }
  // Speak a reply in conversational phrases, fetching the next while this one plays, so the first words
  // come quickly. Stops as soon as the turn moves on (barge-in, tap, a new message, hang-up).
  function speak(text, then) {
    // Synthesize local speech one sentence at a time so each gets its own pace and inflection.
    const parts = call.localVoice ? S.sentences(text, 220) : S.speechChunks(text);
    const mine = call;
    const turn = call.turn;
    call.say?.abort();
    const ctl = new AbortController();
    call.say = ctl;
    const live = () => call === mine && call.turn === turn && !ctl.signal.aborted;
    if (window.speechSynthesis) speechSynthesis.cancel();
    call.playStart = performance.now();
    call.lastSpoken = text;
    setState('speaking');
    (async () => {
      let next = parts.length ? voiceLine(parts[0], ctl.signal) : null;
      for (let i = 0; i < parts.length; i++) {
        const blob = await next;
        if (!live()) return;
        next = i + 1 < parts.length ? voiceLine(parts[i + 1], ctl.signal) : null;
        const played = blob && await playBlob(blob, ctl.signal);
        if (!played && live()) {
          if (mine.preview && mine.tts !== 'browser' && !mine.notedFallback) {
            mine.notedFallback = true;
            caption('note', 'The local engine did not return playable audio. Trying the installed system voice.');
          }
          await sayBrowser(parts[i], ctl.signal);
        }
        if (!live()) return;
      }
      if (call.say === ctl) call.say = null;
      then();
    })();
  }
  // Stop talking (or thinking), drop the reply on its way, and listen. Keep the in-progress microphone capture on barge-in.
  function interrupt(buffered = false) {
    if (!call || !['ringing', 'thinking', 'speaking'].includes(call.state)) return;
    call.turn += 1;
    call.say?.abort();
    call.ask?.abort();
    call.ask = null;
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (buffered) setState('listening');
    else listen();
  }

  // ---------- barge-in ----------
  // The microphone stays open for the call with echo cancellation; a small voice-activity detector
  // (speech.js) decides when the person is talking over the agent.
  // Quiet the reply during likely speech. A short noise releases it without losing the turn.
  function duckReply(mine, active) {
    if (mine.playback) mine.playback.volume = active ? 0.12 : 1;
  }

  function openEar() {
    if (!call || call.muted || call.ear || !navigator.mediaDevices?.getUserMedia || !call.audio || !S) return;
    const mine = call;
    const ear = { stream: null, stop() { if (mine.ear === ear) mine.ear = null; } };
    call.ear = ear;
    // Every reconnect owns its permission request, even during a spoken reply.
    ear.ready = connectEar(mine, ear);
    return ear.ready;
  }

  async function connectEar(mine, ear) {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    } catch (error) {
      if (call === mine && mine.ear === ear) {
        mine.micError = error.name === 'NotAllowedError' ? 'Allow microphone access in this app or browser, then choose Retry microphone.' : 'Connect a microphone or keep typing here.';
        if (mine.state === 'listening') listen();
      }
      ear.stop();
      return;
    }
    if (call !== mine || mine.ear !== ear) return stream.getTracks().forEach((t) => t.stop());
    // Mute and hang-up must release the device even while voice setup is pending.
    ear.stop = () => {
      if (mine.ear === ear) mine.ear = null;
      stream.getTracks().forEach((track) => track.stop());
    };
    mine.micError = '';
    for (const track of stream.getAudioTracks()) track.addEventListener('ended', () => {
      if (call !== mine || mine.ear !== ear) return;
      duckReply(mine, false);
      mine.micError = 'The microphone disconnected. Reconnect it, then choose Retry microphone.';
      if (['listening', 'connecting', 'transcribing'].includes(mine.state)) inputUnavailable(mine.micError, true);
      else {
        ear.stop();
        $('c-retry-mic').hidden = false;
        if (mine.state === 'speaking') setState('speaking');
      }
    }, { once: true });
    const ac = mine.audio;
    await mine.voiceReady;
    if (call !== mine || mine.ear !== ear) return;
    let worklet;
    if (stt !== 'none' && ac.audioWorklet) {
      try {
        await (mine.micModule ??= ac.audioWorklet.addModule('/call-mic.js'));
        worklet = new AudioWorkletNode(ac, 'noctis-call-mic');
      } catch { /* fall back to browser recognition or MediaRecorder */ }
    }
    if (call !== mine || mine.ear !== ear) return stream.getTracks().forEach((t) => t.stop());
    const source = ac.createMediaStreamSource(stream);
    if (worklet) {
      const capture = S.voiceCapture(ac.sampleRate, S.callDetector(ac.sampleRate));
      let pending = false;
      let playbackText;
      worklet.port.onmessage = async ({ data: frame }) => {
        if (call !== mine || mine.ear !== ear || pending) return;
        const now = performance.now();
        const playing = mine.state === 'speaking';
        const active = playing || ['listening', 'ringing'].includes(mine.state)
          || (mine.state === 'thinking' && now - mine.stateAt > 650);
        const result = capture.push(frame, { active, playing, pauseMs: mine.longPause ? 1600 : 750, sinceStart: now - (mine.playStart || 0) });
        if (playing) duckReply(mine, capture.ducking);
        if (result?.started) {
          playbackText = playing ? mine.lastSpoken : undefined;
          interrupt(true);
        }
        if (!result?.audio) return;
        const turn = mine.turn;
        pending = true;
        const ctl = new AbortController();
        ear.transcribing = ctl;
        setState('transcribing');
        const valid = () => call === mine && mine.ear === ear && turn === mine.turn;
        try {
          const body = S.voiceWav(result.audio, ac.sampleRate);
          const j = await api('/api/voice/transcribe', { method: 'POST', body, rawBody: true, signal: ctl.signal, headers: { 'content-type': body.type } });
          if (valid()) {
            if (S.isPlaybackEcho(j.text, playbackText)) listen();
            else receiveTranscript(j.text);
          }
        } catch {
          if (valid() && !ctl.signal.aborted) receiveTranscript('');
        } finally {
          pending = false;
          ear.transcribing = null;
        }
      };
      source.connect(worklet);
      worklet.connect(ac.destination);
      ear.buffered = true;
      ear.stream = stream;
      ear.stop = () => {
        ear.transcribing?.abort();
        worklet.port.close();
        worklet.disconnect();
        source.disconnect();
        stream.getTracks().forEach((t) => t.stop());
        if (mine.ear === ear) mine.ear = null;
      };
      mine.lastInputNote = '';
      if (mine.state === 'listening') listen();
      else if (mine.state === 'speaking') setState('speaking');
      return;
    }
    const an = ac.createAnalyser();
    const detect = S.callDetector(ac.sampleRate);
    an.fftSize = 2 ** Math.ceil(Math.log2(ac.sampleRate * 0.032));
    source.connect(an);
    const buf = new Float32Array(an.fftSize);
    let st = S.vadInit();
    let last = performance.now();
    const iv = setInterval(() => {
      if (call !== mine) return ear.stop();
      if (ac.state !== 'running') return;
      an.getFloatTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += v * v;
      const now = performance.now();
      const speaking = call.state === 'speaking';
      // A moment after a reply is asked for, so the tail of what was just said does not cancel it.
      const active = call.state === 'ringing' || speaking || (call.state === 'thinking' && now - call.stateAt > 650);
      const r = S.vadStep(st, { rms: Math.sqrt(sum / buf.length), dt: Math.min(now - last, 75), active, playing: speaking, sinceStart: now - (call.playStart || 0) });
      last = now;
      st = r.state;
      if (speaking && canRecognize()) duckReply(mine, S.shouldDuck(st));
      const speech = detect(active ? buf : null);
      if (r.barge && canRecognize()) {
        if (speech) interrupt();
        else st = S.vadInit();
      }
    }, 50);
    ear.stream = stream;
    if (mine.state === 'speaking') setState('speaking');
    ear.stop = () => { clearInterval(iv); stream.getTracks().forEach((t) => t.stop()); source.disconnect(); if (mine.ear === ear) mine.ear = null; };
  }

  // ---------- speech in ----------
  function stopMic() { const m = mic; mic = null; m?.stop(); }
  function setMuted(on) {
    call.muted = on;
    if (on) duckReply(call, false);
    $('c-mute').querySelector('span').textContent = on ? 'Unmute' : 'Mute';
    $('c-mute').setAttribute('aria-pressed', on);
    $('c-mute').setAttribute('aria-label', on ? 'Unmute microphone' : 'Mute microphone');
    if (on) {
      stopMic();
      call.ear?.stop();
      if (['listening', 'transcribing', 'connecting'].includes(call.state)) setState('idle');
      else if (call.state === 'speaking') setState('speaking');
    } else {
      call.micError = '';
      call.missedSpeech = 0;
      if (call.state === 'idle') {
        setState('connecting');
        const mine = call;
        Promise.resolve(openEar()).then(() => { if (call === mine && mine.state === 'connecting') listen(); });
      } else openEar();
    }
  }
  const canRecognize = () => stt !== 'none' || Boolean(SR && !call?.noSr);
  function listen() {
    if (!call) return;
    stopMic();
    if (call.muted) return setState('idle');
    if (call.ear && !call.ear.stream) {
      const mine = call;
      setState('connecting');
      const ear = mine.ear;
      void ear.ready.then(() => {
        if (call === mine && (!mine.ear || mine.ear === ear) && mine.state === 'connecting') listen();
      });
      return;
    }
    if (call.ear?.buffered) return setState('listening');
    if (!call.micError && SR && !call.noSr) return hearSr();
    if (!call.micError && stt !== 'none' && navigator.mediaDevices && window.MediaRecorder && call.audio) return hearRec();
    const reason = call.micError || (!window.isSecureContext
      ? 'Open this Noctis workspace over HTTPS to use your microphone.'
      : 'Connect a speech transcriber to use your microphone in this window.');
    inputUnavailable(reason, Boolean(call.micError));
  }
  function inputUnavailable(reason, retry) {
    stopMic();
    call.ear?.stop();
    if (call.lastInputNote !== reason) caption('note', reason);
    call.lastInputNote = reason;
    $('c-retry-mic').hidden = !retry || call.muted;
    $('c-voice-setup').hidden = retry || Boolean(window.kaizen?.isDevice());
    setState('idle');
  }
  function receiveTranscript(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text) return heard(text);
    // Only count actual transcription attempts. Waiting in silence is normal.
    call.missedSpeech = (call.missedSpeech || 0) + 1;
    if (call.missedSpeech >= 3) {
      call.micError = 'Could not hear clear speech. Retry the microphone or type.';
      return inputUnavailable(call.micError, true);
    }
    if (call.missedSpeech === 1) caption('note', 'Could not transcribe that. Speak again or type.');
    listen();
  }
  function hearSr() {
    const r = new SR();
    const mine = call;
    let text = '';
    let line = null;
    let failed = '';
    const started = performance.now();
    r.lang = navigator.language || 'en-US';
    r.interimResults = true;
    const me = { stop: () => { try { r.abort(); } catch { /* not started */ } } };
    mic = me;
    r.onresult = (e) => {
      if (call !== mine || mic !== me) return;
      const results = Array.from(e.results);
      text = results.filter((x) => x.isFinal).map((x) => x[0].transcript).join('').trim();
      line ??= caption('you', '', 'live');
      line.textContent = results.map((x) => x[0].transcript).join('');
    };
    r.onerror = (e) => { failed = e.error; };
    r.onend = () => {
      line?.remove();
      if (call !== mine || mic !== me) return;
      mic = null;
      if (text && !failed) return heard(text);
      if (failed === 'not-allowed' || failed === 'audio-capture') return inputUnavailable('The microphone is blocked. Allow it in browser or system settings, then retry.', true);
      // Some browsers repeatedly end recognition immediately without an error.
      mine.quickEnds = performance.now() - started < 1000 ? (mine.quickEnds || 0) + 1 : 0;
      if ((failed && failed !== 'no-speech') || mine.quickEnds >= 3) {
        mine.quickEnds = 0;
        mine.noSr = true;
        return listen();
      }
      const turn = mine.turn;
      const retry = { stop: () => clearTimeout(timer) };
      const timer = setTimeout(() => {
        if (call === mine && mic === retry && mine.turn === turn && mine.state === 'listening') listen();
      }, 350);
      mic = retry;
    };
    setState('listening');
    try { r.start(); } catch { call.noSr = true; listen(); }
  }
  async function hearRec() {
    const mine = call;
    const turn = mine.turn;
    let stream;
    try { stream = call.ear?.stream ? call.ear.stream.clone() : await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); } catch { if (call !== mine || mine.turn !== turn) return; return inputUnavailable('The microphone is blocked. Allow it in browser or system settings, then retry.', true); }
    if (call !== mine || mine.turn !== turn || mine.muted) return stream.getTracks().forEach((t) => t.stop());
    let rec;
    try { rec = new MediaRecorder(stream); } catch {
      stream.getTracks().forEach((t) => t.stop());
      return inputUnavailable('This browser could not start recording. Retry the microphone or type.', true);
    }
    const chunks = [];
    const ac = mine.audio;
    const an = ac.createAnalyser();
    const source = ac.createMediaStreamSource(stream);
    source.connect(an);
    an.fftSize = 2 ** Math.ceil(Math.log2(ac.sampleRate * 0.032));
    const buf = new Float32Array(an.fftSize);
    const detect = S.callDetector(ac.sampleRate);
    let got = false;
    let quiet = 0;
    let keep = true;
    const stop = () => { if (rec.state !== 'inactive') rec.stop(); };
    const me = { stop: () => { keep = false; stop(); } };
    mic = me;
    const iv = setInterval(() => {
      an.getFloatTimeDomainData(buf);
      if (detect(buf)) { got = true; quiet = 0; }
      else if (got && (quiet += 32) > (mine.longPause ? 1600 : 1200)) stop();
    }, 32);
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    rec.onstop = async () => {
      clearInterval(iv);
      stream.getTracks().forEach((t) => t.stop());
      clearTimeout(deadline);
      source.disconnect();
      if (call !== mine || mine.turn !== turn || !keep) return;
      mic = null;
      if (!got) return listen();
      const ctl = new AbortController();
      const pending = { stop: () => ctl.abort() };
      mic = pending;
      setState('transcribing');
      try {
        const blob = new Blob(chunks, { type: (rec.mimeType || 'audio/webm').split(';')[0] });
        const j = await api('/api/voice/transcribe', { method: 'POST', body: blob, signal: ctl.signal, rawBody: true, headers: { 'content-type': blob.type } });
        if (call === mine && mic === pending && mine.turn === turn && !mine.muted) receiveTranscript(j.text);
      } catch {
        if (call === mine && mine.turn === turn && !mine.muted && !ctl.signal.aborted) {
          receiveTranscript('');
        }
      } finally {
        if (mic === pending) mic = null;
      }
    };
    setState('listening');
    rec.start();
    const deadline = setTimeout(stop, 45000);
  }

  // ---------- a turn ----------
  async function heard(text) {
    if (!call) return;
    const mine = call;
    stopMic();
    const turn = ++call.turn;
    call.ear?.transcribing?.abort();
    call.ask?.abort();
    call.say?.abort();
    if (window.speechSynthesis) speechSynthesis.cancel();
    mine.quickEnds = 0;
    mine.missedSpeech = 0;
    mine.lastRequest = text;
    $('c-draft').hidden = false;
    caption('you', text);
    setState('thinking');
    const ac = new AbortController();
    call.ask = ac;
    try {
      const history = mine.history.map(({ role, text }) => ({ role, text: String(text ?? '').slice(0, 400) }));
      const j = await api('/api/call', { method: 'POST', signal: ac.signal, body: JSON.stringify({ who: call.id, name: call.name, plan: call.plan, text, history }) });
      // A reply to something already talked over is dropped.
      if (call !== mine || call.turn !== turn) return;
      call.ask = null;
      call.history.push({ role: 'user', text }, { role: 'kai', text: j.text });
      call.history = call.history.slice(-8);
      caption('them', j.text || '…');
      if (j.relayed) caption('note', `Passed on for its next check-in: ${j.relayed}`, 'good');
      if (j.notRelayed) caption('note', 'It is not working right now, so nothing was passed on. Tell Kai in Chat to act on it.');
      speak(j.text || '', listen);
    } catch (err) {
      if (call !== mine || call.turn !== turn || err.name === 'AbortError' || err.message === 'auth') return;
      caption('note', 'Kai could not finish that reply. Try again or check your connected models in Settings.');
      setState('idle');
      listen();
    }
  }

  function open(c) {
    build();
    if (call) close();
    back = document.activeElement;
    call = { ...c, history: [], muted: false, state: 'ringing', turn: 0, tts: 'browser', say: null, ask: null, ear: null };
    document.body.classList.add('in-call');
    $('call').hidden = false;
    $('call').style.setProperty('--hue', c.hue);
    $('c-portrait').dataset.char = c.char;
    delete $('c-name').dataset.time;
    $('c-name').textContent = c.name;
    $('c-task').textContent = c.preview ? 'Voice preview · microphone off' : [c.task, c.status].filter(Boolean).join(' · ') || (c.id === 'kai' ? 'Coding assistant' : 'Available');
    $('c-mute').hidden = $('c-panel').hidden = $('c-type').hidden = Boolean(c.preview);
    $('c-end').setAttribute('aria-label', c.preview ? 'Close preview' : 'End call');
    $('c-caps').innerHTML = '';
    $('c-voice-setup').hidden = true;
    $('c-retry-mic').hidden = true;
    $('c-input').value = '';
    $('c-draft').hidden = true;
    $('c-pause').setAttribute('aria-pressed', 'false');
    $('c-mute').querySelector('span').textContent = 'Mute';
    $('c-mute').setAttribute('aria-pressed', 'false');
    $('c-mute').setAttribute('aria-label', 'Mute microphone');
    setState('ringing');
    blinking();
    $('c-end').focus();
    const mine = call;
    if (window.AudioContext) {
      mine.audio = new AudioContext();
      mine.audio.resume().catch(() => {});
    }
    if (c.preview) {
      mine.voiceProfile = c.engineInfo.profile;
      const selected = c.engineInfo.engines?.find((engine) => engine.id === c.engineInfo.order?.[0]);
      mine.localVoice = Boolean(selected?.local);
      if (!mine.voiceProfile?.voice && selected?.local) mine.tts = 'server';
      const voice = voiceFor('kai', mine.voiceProfile?.voice);
      caption('note', mine.tts === 'server' ? selected.label : voice ? `Installed voice · ${voice.name}` : 'No installed voice is available.');
      const line = 'Hey, I’m Kai. Tell me what you’re working on. We can talk it through, or I can help you get started.';
      caption('them', line);
      speak(line, () => setState('idle'));
      return;
    }
    stt = 'none';
    mine.voiceReady = api('/api/voice').then((v) => { if (call === mine) stt = v.stt || 'none'; }).catch(() => {});
    openEar();
    Promise.allSettled([
      mine.voiceReady,
      api('/api/voice/engines').then((v) => {
        if (call !== mine) return;
        mine.voiceProfile = v.profile;
        mine.localVoice = Boolean(v.engines?.find((engine) => engine.id === v.order?.[0])?.local);
        if (v.order?.length && !(mine.char === 'kai' && mine.voiceProfile?.voice)) mine.tts = 'server';
      }),
    ]).finally(() => {
      setTimeout(() => {
        if (call !== mine || mine.turn !== 0) return;
        const hi = c.id === 'kai' ? 'Hey, I’m Kai. What are we working on today?' : c.task ? `Hi, ${c.name} here. Ask me about ${c.task.length > 60 ? 'what I am doing' : c.task}.` : `Hi, ${c.name} here. I am free right now.`;
        caption('them', hi);
        speak(hi, listen);
      }, reduce.matches ? 100 : 250);
    });
    const t0 = Date.now();
    clearInterval(clock);
    clock = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); $('c-name').dataset.time = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; }, 1000);
  }
  function close() {
    if (!call) return;
    const c = call;
    call = null;
    stopMic();
    c.turn += 1;
    c.say?.abort();
    c.ask?.abort();
    c.ear?.stop();
    c.audio?.close().catch(() => {});
    clearInterval(mouthTimer);
    clearInterval(clock);
    clearTimeout(blinkTimer);
    if (window.speechSynthesis) speechSynthesis.cancel();
    $('call').hidden = true;
    document.body.classList.remove('in-call');
    document.dispatchEvent(new CustomEvent('kz:call', { detail: { who: c.id, state: 'ended' } }));
    c.onClose?.();
    back?.focus?.();
  }
  if (window.speechSynthesis) speechSynthesis.getVoices(); // some browsers load them on first ask
  window.kaizenCall = { open, close, installedVoices, preview: (engineInfo) => open({ id: 'kai', char: 'kai', name: 'Kai', preview: true, engineInfo }), active: () => Boolean(call) };
})();
