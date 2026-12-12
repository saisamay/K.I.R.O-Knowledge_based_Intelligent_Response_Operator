/* Kiro shared game console v2: lifecycle state machine, HUD, results and SDK bridge. */
(function (root) {
  'use strict';
  const R = root.KiroShared;
  if (!R) return;
  const STORAGE_PREFIX = 'kiro:console:v2:';

  function safeParse(value) {
    try { return value ? JSON.parse(value) : null; } catch (_) { return null; }
  }

  function create(options) {
    const game = options.game || {};
    const definition = (root.KiroEngines && root.KiroEngines.get(game.id)) || null;
    const mount = options.mount;
    const sdk = options.sdk || root.PreviewGameSDK || null;
    const player = options.player || null;
    const verified = options.verified && typeof options.submitVerifiedProof === 'function' ? options.verified : null;
    if (!definition) throw new Error('This game is not available in this build.');
    if (!mount) throw new Error('No game stage was provided.');

    const sound = R.createSound();
    const localKey = STORAGE_PREFIX + (player || 'preview') + ':' + game.id;
    let stored = null;
    if (!verified) try {
      const fromSdk = sdk && typeof sdk.loadState === 'function' ? sdk.loadState() : null;
      if (fromSdk && fromSdk.v === 2) stored = fromSdk;
      else stored = safeParse(root.localStorage.getItem(localKey));
    } catch (_) { stored = null; }
    if (stored && stored.v !== 2) stored = null;

    let state = 'idle';
    let engine = null;
    let stageSizeObserver = null;
    let destroyed = false;
    let completed = false;
    let runToken = 0;
    let score = 0;
    let level = (stored && Number.isFinite(stored.level)) ? stored.level : 1;
    let best = Math.max(Number(options.best) || 0, stored && Number(stored.best) || 0);
    let difficulty = verified?.difficulty || (stored && stored.difficulty) || (definition.difficulties && definition.difficulties[0] && definition.difficulties[0].id) || 'normal';
    let muted = false;
    let lastScoreEmit = 0;
    let lastEmittedScore = -1;
    let sessionStarted = false;
    let timerValue = null;
    let levelVisible = false;
    let statusTimer = 0;
    let startTimer = 0;
    let firstFrame = 0;
    let el = null;
    let offs = [];
    let resumeOffer = Boolean(stored && stored.state && !stored.finished);

    try { muted = root.localStorage.getItem('kiro:console:muted') === '1'; } catch (_) {}
    sound.setMuted(muted);

    function emit(type, detail) {
      try { if (sdk && typeof sdk.emit === 'function') sdk.emit(type, detail || {}); } catch (_) {}
    }

    function serialize() {
      let inner = null;
      try { inner = engine && typeof engine.serialize === 'function' ? engine.serialize() : null; } catch (_) { inner = null; }
      return {
        v: 2,
        gameId: game.id,
        score: Math.max(0, Math.floor(score)),
        best: Math.max(0, Math.floor(best)),
        level: Math.max(0, Math.floor(level)),
        difficulty,
        state: inner,
        finished: state === 'completed' || state === 'failed',
        updatedAt: Date.now()
      };
    }

    function persist() {
      if (destroyed || verified) return;
      const payload = serialize();
      try {
        if (sdk && typeof sdk.saveState === 'function') sdk.saveState(payload);
        else root.localStorage.setItem(localKey, JSON.stringify(payload));
      } catch (_) {
        try { root.localStorage.setItem(localKey, JSON.stringify(payload)); } catch (_) {}
      }
      try { if (sdk && typeof sdk.saveProgress === 'function') sdk.saveProgress({ score: Math.max(0, Math.floor(best)), level: Math.max(0, Math.floor(level)) }); } catch (_) {}
    }

    function setText(node, text) { if (node) node.textContent = String(text); }

    function updateHud() {
      if (!el) return;
      setText(el.score, score);
      setText(el.best, best);
      el.levelWrap.hidden = !levelVisible;
      setText(el.level, level);
      el.timerWrap.hidden = timerValue === null;
      if (timerValue !== null) setText(el.timer, R.formatTime(timerValue));
    }

    function status(text, ms) {
      if (!el) return;
      el.status.textContent = text || '';
      clearTimeout(statusTimer);
      if (ms) statusTimer = setTimeout(() => { if (el) el.status.textContent = ''; }, ms);
    }

    function syncControls() {
      if (!el) return;
      el.root.dataset.playState = state;
      const playing = state === 'playing';
      const paused = state === 'paused';
      const hasEngine = Boolean(engine);
      el.start.disabled = !(state === 'idle' || (state === 'failed' && !engine));
      el.start.textContent = resumeOffer && !sessionStarted ? 'Continue' : 'Start';
      el.pause.disabled = !(playing || paused);
      el.pause.textContent = paused ? 'Resume' : 'Pause';
      el.restart.hidden = Boolean(verified);
      el.restart.disabled = Boolean(verified) || !hasEngine && state === 'idle';
      el.difficulty.disabled = playing || paused || state === 'loading';
      el.sound.textContent = muted ? 'Sound off' : 'Sound on';
      el.sound.setAttribute('aria-pressed', String(!muted));
    }

    function hideResults() {
      if (el) el.results.hidden = true;
    }

    function showResults(result) {
      if (!el) return;
      const win = Boolean(result.win);
      el.resultsTitle.textContent = win ? 'Level complete' : 'Round over';
      el.resultsDetail.textContent = result.detail || (win ? 'You finished the game.' : 'Try again when you are ready.');
      el.resultsScore.textContent = verified ? '—' : String(Math.max(0, Math.floor(score)));
      el.resultsBest.textContent = String(Math.max(0, Math.floor(best)));
      el.resultsBadge.textContent = verified ? 'No verified points for this round.' : 'Unverified preview result · no online coins';
      el.retryProof.hidden = true;
      el.resultsBadge.className = 'kc-badge ' + (win ? 'kc-badge-win' : 'kc-badge-fail');
      el.next.hidden = Boolean(verified) || !(win && engine && typeof engine.nextLevel === 'function');
      el.results.hidden = false;
      el.resultsCard.focus({ preventScroll: true });
    }

    function submitProof(proof) {
      if (!proof || !el || destroyed) return;
      const token = runToken;
      let busy = false;
      async function send() {
        if (busy || destroyed || token !== runToken) return;
        busy = true;
        el.retryProof.hidden = true;
        el.resultsBadge.textContent = 'Checking round…';
        try {
          const result = await options.submitVerifiedProof(proof);
          if (destroyed || token !== runToken) return;
          if (![result?.points, result?.reward, result?.pendingPoints].every(n => Number.isSafeInteger(n) && n >= 0)) {
            throw new Error('Verified result unavailable');
          }
          el.resultsScore.textContent = String(result.points);
          el.resultsBadge.textContent = result.points + ' verified points · ' + result.pendingPoints + ' banked · +' + result.reward + ' coins';
        } catch (_) {
          if (destroyed || token !== runToken) return;
          el.resultsBadge.textContent = 'Verification not confirmed. You can retry the same round.';
          el.retryProof.hidden = false;
        } finally { busy = false; }
      }
      el.retryProof.onclick = send;
      send();
    }

    function complete(result) {
      if (destroyed || completed) return false;
      if (state !== 'playing' && state !== 'paused') return false;
      completed = true;
      const win = Boolean(result && result.win);
      const detail = result && result.detail ? String(result.detail).slice(0, 180) : '';
      if (result && Number.isFinite(result.score)) score = Math.max(0, Math.floor(result.score));
      if (result && Number.isFinite(result.level)) level = Math.max(0, Math.floor(result.level));
      try { if (engine && typeof engine.pause === 'function') engine.pause(); } catch (error) { R.safeError(error); }
      if (!verified && score > best) {
        best = score;
        try { if (typeof options.onBest === 'function') options.onBest(best); } catch (_) {}
      }
      state = win ? 'completed' : 'failed';
      persist();
      emit('session:end', { win, score, level, detail });
      emit('session:complete', { win, score, level, detail, verified: false });
      if (win) {
        emit('level:complete', { score, level });
        emit('achievement:earned', { achievement: 'level-complete', level, verified: false });
      }
      emit('reward:eligible', {
        level,
        score,
        verification: game.rewardVerification || 'none',
        verified: false,
        note: 'Client-reported result. Backend verification is required before any coin award.'
      });
      if (win) sound.win(); else sound.bad();
      updateHud();
      syncControls();
      showResults({ win, detail });
      if (verified && result.proof) submitProof(result.proof);
      try { if (typeof options.onComplete === 'function') options.onComplete({ win, score, level, detail, gameId: game.id }); } catch (_) {}
      return true;
    }

    function context() {
      return {
        root: el.stage,
        game,
        difficulty,
        verified,
        saved: stored && stored.state ? stored.state : null,
        rng: R.rng(game.id + ':' + difficulty + ':' + R.todayKey()),
        setScore(value) {
          const next = Math.max(0, Math.floor(Number(value) || 0));
          if (next === score) return;
          score = next;
          updateHud();
          const now = Date.now();
          if (now - lastScoreEmit > 400) {
            lastScoreEmit = now; lastEmittedScore = next;
            emit('score:update', { score });
          }
        },
        addScore(value) { this.setScore(score + (Number(value) || 0)); },
        setLevel(value) {
          levelVisible = true;
          level = Math.max(0, Math.floor(Number(value) || 0));
          updateHud();
        },
        setTimer(seconds) {
          timerValue = seconds === null || seconds === undefined ? null : Math.max(0, Number(seconds) || 0);
          updateHud();
        },
        setStatus(text, ms) { status(text, ms); },
        finish(result) { complete(result || {}); },
        fail(detail) { complete({ win: false, detail: detail || 'Round over.' }); },
        save() { persist(); },
        get score() { return score; },
        get level() { return level; },
        sfx: sound,
        shared: R
      };
    }

    function teardownEngine() {
      if (!engine) return;
      try { if (typeof engine.destroy === 'function') engine.destroy(); } catch (error) { R.safeError(error); }
      engine = null;
    }

    function startFresh(savedState) {
      if (destroyed) return;
      const token = ++runToken;
      completed = false;
      state = 'loading';
      hideResults();
      el.stage.replaceChildren(el.loading);
      el.loading.hidden = false;
      status('Loading ' + (game.title || 'game') + '…');
      syncControls();
      clearTimeout(startTimer);
      startTimer = setTimeout(() => {
        if (destroyed || token !== runToken) return;
        let phase = 'engine-create';
        try {
          stored = savedState ? { v: 2, state: savedState, difficulty } : stored;
          options.onStartPhase?.('engine-start-requested');
          engine = definition.create(context());
          if (!engine || typeof engine.start !== 'function') throw new Error('Game engine failed to start.');
          options.onStartPhase?.(phase);
          phase = 'engine-start';
          engine.start();
          state = 'playing';
          options.onStartPhase?.(phase);
          cancelAnimationFrame(firstFrame);
          firstFrame = requestAnimationFrame(() => {
            if (!destroyed && token === runToken) options.onStartPhase?.('first-frame');
          });
          el.loading.hidden = true;
          if (!sessionStarted) {
            sessionStarted = true;
            emit('session:start', { difficulty, restored: Boolean(savedState) });
          }
          status('Playing. Use Pause to take a break.', 1600);
          updateHud();
          syncControls();
        } catch (error) {
          state = 'failed';
          el.loading.hidden = true;
          teardownEngine();
          options.onStartPhase?.(phase, 'failed', error);
          emit('error', { message: 'Game failed to start.', code: 'engine-start' });
          el.stage.replaceChildren();
          const box = R.el('div', 'kc-error');
          box.append(R.el('p', '', 'This game could not start.'), R.button('Try again', 'kc-btn kc-primary'));
          box.querySelector('button').addEventListener('click', () => startFresh(null));
          el.stage.append(box);
          syncControls();
        }
      }, 30);
    }

    function restoreOrStart() {
      const saved = resumeOffer && stored && stored.state ? stored.state : null;
      if (!saved) stored = null;
      resumeOffer = Boolean(saved);
      startFresh(saved);
    }

    function pause() {
      if (state !== 'playing' || !engine) return false;
      try { if (typeof engine.pause === 'function') engine.pause(); } catch (error) { R.safeError(error); }
      state = 'paused';
      persist();
      emit('session:pause', { score, level });
      status(verified ? 'Paused. Verified time keeps running.' : 'Paused. Your progress is saved on this device.');
      syncControls();
      return true;
    }

    function resume() {
      if (state !== 'paused' || !engine) return false;
      try { if (typeof engine.resume === 'function') engine.resume(); } catch (error) { R.safeError(error); }
      state = 'playing';
      emit('session:resume', { score, level });
      status('');
      syncControls();
      return true;
    }

    function restart() {
      if (verified) { options.onVerifiedReplay?.(); return; }
      if (state === 'playing' || state === 'paused') {
        try { if (typeof engine.pause === 'function') engine.pause(); } catch (_) {}
      }
      teardownEngine();
      stored = null;
      resumeOffer = false;
      score = 0;
      timerValue = null;
      completed = false;
      updateHud();
      startFresh(null);
    }

    function nextLevel() {
      if (verified || !engine || typeof engine.nextLevel !== 'function') return false;
      try {
        const advanced = engine.nextLevel();
        if (advanced === false) return false;
      } catch (error) { R.safeError(error); return false; }
      completed = false;
      score = 0;
      timerValue = null;
      hideResults();
      state = 'playing';
      updateHud();
      syncControls();
      emit('level:start', { level });
      return true;
    }

    function destroy() {
      if (destroyed) return;
      if (state === 'playing' || state === 'paused') {
        try { if (typeof engine.pause === 'function') engine.pause(); } catch (_) {}
        persist();
      }
      destroyed = true;
      stageSizeObserver?.disconnect();
      stageSizeObserver = null;
      runToken++;
      clearTimeout(statusTimer);
      clearTimeout(startTimer);
      cancelAnimationFrame(firstFrame);
      teardownEngine();
      sound.dispose();
      offs.forEach((off) => { try { off(); } catch (_) {} });
      offs = [];
      state = 'idle';
      if (el) el.root.remove();
      el = null;
    }

    function setMuted(value) {
      muted = Boolean(value);
      sound.setMuted(muted);
      try { root.localStorage.setItem('kiro:console:muted', muted ? '1' : '0'); } catch (_) {}
      if (el) {
        el.sound.textContent = muted ? 'Sound off' : 'Sound on';
        el.sound.setAttribute('aria-pressed', String(!muted));
      }
    }

    function open() {
      if (el) return;
      el = {};
      el.root = R.el('section', 'kc');
      el.root.style.setProperty('--kc-accent', game.color || '#8e9dff');
      el.root.setAttribute('aria-label', (game.title || 'Game') + ' console');

      el.top = R.el('div', 'kc-top');
      const hud = R.el('div', 'kc-hud');
      el.scoreWrap = R.el('div', 'kc-hud-item');
      el.score = R.el('b', '', '0');
      el.scoreWrap.append(R.el('span', '', 'Score'), el.score);
      el.levelWrap = R.el('div', 'kc-hud-item');
      el.level = R.el('b', '', String(level));
      el.levelWrap.append(R.el('span', '', 'Level'), el.level);
      el.levelWrap.hidden = true;
      el.timerWrap = R.el('div', 'kc-hud-item');
      el.timer = R.el('b', '', '0:00');
      el.timerWrap.append(R.el('span', '', 'Time'), el.timer);
      el.timerWrap.hidden = true;
      el.bestWrap = R.el('div', 'kc-hud-item');
      el.best = R.el('b', '', String(best));
      el.bestWrap.append(R.el('span', '', 'Best'), el.best);
      hud.append(el.scoreWrap, el.levelWrap, el.timerWrap, el.bestWrap);
      el.top.append(hud);
      el.root.append(el.top);

      el.body = R.el('div', 'kc-body');
      el.stage = R.el('div', 'kc-stage');
      // WebView container units sometimes reflect a smaller viewport than
      // the visible stage after the Android system bars change.
      if (typeof root.ResizeObserver === 'function') {
        const stage = el.stage;
        stageSizeObserver = new root.ResizeObserver(() => {
          const height = stage.clientHeight;
          const width = stage.clientWidth;
          if (height > 0 && width > 0) {
            stage.style.setProperty('--kiro-stage-px', height + 'px');
            stage.toggleAttribute('data-kiro-tall', height >= width);
            stage.toggleAttribute('data-kiro-compact', height < 440);
          }
        });
        stageSizeObserver.observe(stage);
      }
      el.loading = R.el('div', 'kc-loading');
      el.loading.append(R.el('span', 'kc-spinner'), R.el('p', '', 'Preparing game…'));
      el.loading.hidden = true;
      el.stage.append(el.loading);

      el.intro = R.el('div', 'kc-intro');
      const how = document.createElement('details');
      how.className = 'kc-how';
      how.open = true;
      how.append(R.el('summary', '', 'How to play'), R.el('p', '', definition.howTo || game.instructions || game.description || 'Tap Start to play.'));
      el.difficultyWrap = R.el('label', 'kc-difficulty');
      el.difficulty = document.createElement('select');
      el.difficulty.setAttribute('aria-label', 'Difficulty');
      const diffs = definition.difficulties && definition.difficulties.length
        ? definition.difficulties
        : [{ id: 'normal', label: 'Normal' }];
      diffs.forEach((item) => {
        const option = document.createElement('option');
        option.value = item.id;
        option.textContent = item.label;
        el.difficulty.append(option);
      });
      if (!diffs.some((item) => item.id === difficulty)) difficulty = diffs[0].id;
      el.difficulty.value = difficulty;
      el.difficultyWrap.append(R.el('span', '', 'Difficulty'), el.difficulty);
      el.difficultyWrap.hidden = Boolean(verified) || diffs.length <= 1;
      if (game.daily && !verified) {
        el.daily = R.el('p', 'kc-daily', 'Daily challenge: ' + R.todayKey() + ' · same puzzle for everyone today.');
      }
      el.intro.append(how, el.difficultyWrap);
      if (el.daily) el.intro.append(el.daily);
      el.intro.append(R.el('p', 'kc-note', 'Results are local preview results. Online coins require server verification.'));
      el.stage.append(el.intro);

      el.status = R.el('p', 'kc-status');
      el.status.setAttribute('role', 'status');
      el.status.setAttribute('aria-live', 'polite');
      el.body.append(el.stage, el.status);

      el.results = R.el('div', 'kc-results');
      el.results.hidden = true;
      el.resultsCard = R.el('div', 'kc-results-card');
      el.resultsCard.tabIndex = -1;
      el.resultsTitle = R.el('h3', '', 'Level complete');
      el.resultsDetail = R.el('p', '', '');
      const stats = R.el('div', 'kc-result-stats');
      const s1 = R.el('div', '', '');
      s1.append(R.el('span', '', verified ? 'Verified points' : 'Score'), R.el('b', '', '0'));
      el.resultsScore = s1.querySelector('b');
      const s2 = R.el('div', '', '');
      s2.append(R.el('span', '', 'Best'), R.el('b', '', '0'));
      el.resultsBest = s2.querySelector('b');
      stats.append(s1);
      if (!verified) stats.append(s2);
      el.resultsBadge = R.el('p', 'kc-badge', 'Unverified preview result · no online coins');
      const resultActions = R.el('div', 'kc-result-actions');
      el.next = R.button('Next level', 'kc-btn kc-primary');
      el.replay = R.button(verified ? 'New verified round' : 'Play again', 'kc-btn');
      el.retryProof = R.button('Retry verification', 'kc-btn');
      el.retryProof.hidden = true;
      el.resultExit = R.button('Exit', 'kc-btn kc-ghost');
      el.next.addEventListener('click', () => { if (!nextLevel()) restart(); });
      el.replay.addEventListener('click', restart);
      el.resultExit.addEventListener('click', () => { if (typeof options.onExit === 'function') options.onExit(); });
      resultActions.append(el.next, el.retryProof, el.replay, el.resultExit);
      el.resultsCard.append(el.resultsTitle, el.resultsDetail, stats, el.resultsBadge, resultActions);
      el.results.append(el.resultsCard);
      el.body.append(el.results);

      el.controls = R.el('div', 'kc-controls');
      el.start = R.button('Start', 'kc-btn kc-primary');
      el.pause = R.button('Pause', 'kc-btn');
      el.restart = R.button('Restart', 'kc-btn');
      el.exit = R.button('Exit', 'kc-btn kc-ghost');
      el.sound = R.button(muted ? 'Sound off' : 'Sound on', 'kc-btn kc-ghost');
      el.sound.setAttribute('aria-pressed', String(!muted));
      el.pause.disabled = true;
      el.restart.disabled = true;
      el.start.addEventListener('click', (event) => { event.preventDefault(); restoreOrStart(); });
      el.pause.addEventListener('click', (event) => { event.preventDefault(); if (state === 'paused') resume(); else pause(); });
      el.restart.addEventListener('click', (event) => { event.preventDefault(); restart(); });
      el.exit.addEventListener('click', (event) => { event.preventDefault(); if (typeof options.onExit === 'function') options.onExit(); });
      el.sound.addEventListener('click', (event) => { event.preventDefault(); setMuted(!muted); });
      el.difficulty.addEventListener('change', () => {
        difficulty = el.difficulty.value;
        try { root.localStorage.setItem('kiro:console:difficulty:' + game.id, difficulty); } catch (_) {}
        if (engine) { teardownEngine(); score = 0; timerValue = null; updateHud(); el.stage.replaceChildren(el.intro, el.loading); }
        status('Difficulty set to ' + difficulty + '. Press Start.');
      });
      el.controls.append(el.start, el.pause, el.restart, el.exit, el.sound);
      el.root.append(el.body, el.controls);
      mount.replaceChildren(el.root);

      offs.push(R.listen(document, 'visibilitychange', () => {
        if (document.hidden && state === 'playing') pause();
      }));
      offs.push(R.listen(el.root, 'keydown', (event) => {
        if (event.key === 'Escape' && (state === 'playing' || state === 'paused') && typeof options.onExit === 'function') {
          event.preventDefault();
          options.onExit();
        }
      }));

      updateHud();
      syncControls();
      status(resumeOffer ? 'A saved game was found. Press Continue to resume.' : 'Choose a difficulty and press Start.');
      try { if (typeof options.onState === 'function') options.onState({ state: 'idle', score, best, level }); } catch (_) {}
    }

    return {
      open,
      start: restoreOrStart,
      close: destroy,
      destroy,
      pause,
      resume,
      restart,
      nextLevel,
      get state() { return state; },
      get score() { return score; },
      get best() { return best; }
    };
  }

  root.KiroConsole = { create, version: '2.0.0' };
})(typeof globalThis !== 'undefined' ? globalThis : this);
