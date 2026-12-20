(function () {
  const P = window.SBD_PROGRAM;
  const STATE_KEY = 'sbd_workout_state_v1';
  const CLOUD_KEY = 'sbd_cloud_cfg_v1';
  const DIRTY_KEY = 'sbd_dirty_v1';
  const TIMER_KEY = 'sbd_rest_timer_v1';

  const isLocalPC = ['localhost', '127.0.0.1'].includes(window.location.hostname);

  function isStandalone() {
    return window.navigator.standalone === true ||
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  }

  let state = loadLocalState();
  let cloudCfg = loadCloudCfg();
  let pcStatus = { cloudConnected: false, pagesUrl: null, autostartEnabled: false, excelPending: false };
  let activeTab = 'workout';
  let activeWeek = 1;
  let activeDay = 1;
  let wellnessOpen = false;
  let warmupWeight = 110;
  let syncState = 'idle'; // idle | syncing | ok | offline | error
  let syncMsg = '';
  let timerInterval = null;
  let pushTimer = null;

  // --- Хранилище и декодирование ключа подключения ---
  function loadLocalState() {
    try {
      const raw = localStorage.getItem(STATE_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return P.createDefaultState();
  }

  function saveStateLocalOnly(s) {
    state = s;
    try {
      localStorage.setItem(STATE_KEY, JSON.stringify(state));
    } catch (_) {}
  }

  function loadCloudCfg() {
    try {
      const raw = localStorage.getItem(CLOUD_KEY);
      if (raw) return JSON.parse(raw);
    } catch (_) {}
    return null;
  }

  function saveCloudCfg(cfg) {
    cloudCfg = cfg;
    try {
      if (cfg) localStorage.setItem(CLOUD_KEY, JSON.stringify(cfg));
      else localStorage.removeItem(CLOUD_KEY);
    } catch (_) {}
  }

  function decodePairKey(pairKey) {
    try {
      let b64 = String(pairKey || '').trim().replace(/-/g, '+').replace(/_/g, '/');
      while (b64.length % 4) b64 += '=';
      const json = decodeURIComponent(escape(atob(b64)));
      const parsed = JSON.parse(json);
      if (parsed && parsed.t && parsed.g) {
        return { token: parsed.t, gistId: parsed.g };
      }
    } catch (_) {}
    return null;
  }

  function checkHashConnect() {
    const h = window.location.hash || '';
    if (h.startsWith('#connect=')) {
      const key = h.slice('#connect='.length);
      const decoded = decodePairKey(key);
      if (decoded) {
        saveCloudCfg(decoded);
        // На iOS в обычном Safari НЕ удаляем #connect= из URL, чтобы при "На экран Домой" закладка унаследовала ключ!
        if (isStandalone() && window.history && window.history.replaceState) {
          window.history.replaceState(null, '', window.location.pathname + window.location.search);
        }
      }
    }
  }

  function mergeRecordMap(localMap = {}, remoteMap = {}) {
    const out = {};
    const keys = new Set([...Object.keys(localMap || {}), ...Object.keys(remoteMap || {})]);
    for (const k of keys) {
      const a = localMap ? localMap[k] : null;
      const b = remoteMap ? remoteMap[k] : null;
      if (a && !b) out[k] = a;
      else if (!a && b) out[k] = b;
      else if (a && b) {
        out[k] = (Number(b.updatedAt) || 0) >= (Number(a.updatedAt) || 0) ? b : a;
      }
    }
    return out;
  }

  function mergeStates(a, b) {
    if (!b || typeof b !== 'object') return a;
    if (!a || typeof a !== 'object') return b;
    const ls = a.settings || {};
    const rs = b.settings || {};
    const useRemoteSettings = (Number(rs.updatedAt) || 0) >= (Number(ls.updatedAt) || 0);
    return {
      version: Math.max(Number(a.version) || 1, Number(b.version) || 1),
      updatedAt: Math.max(Number(a.updatedAt) || 0, Number(b.updatedAt) || 0),
      settings: useRemoteSettings ? JSON.parse(JSON.stringify(rs)) : JSON.parse(JSON.stringify(ls)),
      days: mergeRecordMap(a.days, b.days),
      sets: mergeRecordMap(a.sets, b.sets),
      measurements: mergeRecordMap(a.measurements, b.measurements)
    };
  }

  // --- Синхронизация (ПК API или прямой GitHub Secret Gist на iPhone) ---
  function updateSyncPill() {
    const el = document.getElementById('syncPill');
    if (!el) return;
    el.className = 'sync-pill';
    if (syncState === 'syncing') {
      el.textContent = '⏳ Синхр...';
      el.classList.add('warn');
    } else if (syncState === 'ok') {
      el.textContent = isLocalPC ? '✅ ПК + Excel' : '☁️ Синхронизировано';
      el.classList.add('ok');
    } else if (syncState === 'offline') {
      el.textContent = '📴 Офлайн (сохранено)';
      el.classList.add('warn');
    } else if (syncState === 'error') {
      el.textContent = '⚠️ Ошибка синхр.';
      el.classList.add('err');
    } else {
      el.textContent = cloudCfg || isLocalPC ? '☁️ Готов' : '📱 Локально';
    }
  }

  async function syncWithServerOrCloud(forcePush = false) {
    if (isLocalPC) {
      syncState = 'syncing';
      updateSyncPill();
      try {
        const res = await fetch('/api/state', { cache: 'no-store' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        const data = await res.json();
        if (data.status) pcStatus = data.status;
        if (data.state) {
          const merged = mergeStates(state, data.state);
          const localDirty = localStorage.getItem(DIRTY_KEY) === '1';
          saveStateLocalOnly(merged);
          if (localDirty || forcePush || JSON.stringify(merged) !== JSON.stringify(data.state)) {
            await pushLocalServer(merged);
          }
        }
        localStorage.removeItem(DIRTY_KEY);
        syncState = 'ok';
        syncMsg = '';
      } catch (e) {
        syncState = navigator.onLine ? 'error' : 'offline';
        syncMsg = e.message;
      }
      updateSyncPill();
      render();
      return;
    }

    if (!cloudCfg || !cloudCfg.token || !cloudCfg.gistId) {
      syncState = navigator.onLine ? 'idle' : 'offline';
      updateSyncPill();
      return;
    }

    if (!navigator.onLine) {
      syncState = 'offline';
      updateSyncPill();
      return;
    }

    syncState = 'syncing';
    updateSyncPill();
    try {
      const getRes = await fetch(`https://api.github.com/gists/${cloudCfg.gistId}?t=${Date.now()}`, {
        cache: 'no-store',
        headers: {
          'Accept': 'application/vnd.github+json',
          'Authorization': `Bearer ${cloudCfg.token}`
        }
      });
      if (!getRes.ok) throw new Error(`Gist GET ${getRes.status}`);
      const gistData = await getRes.json();
      const file = gistData.files && gistData.files['sbd_workout_state.json'];
      let remote = null;
      if (file && file.content) {
        try { remote = JSON.parse(file.content); } catch (_) {}
      }

      const merged = mergeStates(state, remote);
      const changedRemote = !remote || forcePush || JSON.stringify(merged) !== JSON.stringify(remote);
      saveStateLocalOnly(merged);

      if (changedRemote || localStorage.getItem(DIRTY_KEY) === '1') {
        const patchRes = await fetch(`https://api.github.com/gists/${cloudCfg.gistId}`, {
          method: 'PATCH',
          headers: {
            'Accept': 'application/vnd.github+json',
            'Authorization': `Bearer ${cloudCfg.token}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({
            files: {
              'sbd_workout_state.json': { content: JSON.stringify(merged, null, 2) }
            }
          })
        });
        if (!patchRes.ok) throw new Error(`Gist PATCH ${patchRes.status}`);
      }
      localStorage.removeItem(DIRTY_KEY);
      syncState = 'ok';
      syncMsg = '';
    } catch (e) {
      syncState = navigator.onLine ? 'error' : 'offline';
      syncMsg = e.message;
    }
    updateSyncPill();
    render();
  }

  async function pushLocalServer(targetState) {
    const res = await fetch('/api/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ state: targetState })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    if (data.status) pcStatus = data.status;
    if (data.state) saveStateLocalOnly(data.state);
  }

  function schedulePush() {
    localStorage.setItem(DIRTY_KEY, '1');
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      syncWithServerOrCloud(true);
    }, 800);
  }

  function touchState() {
    state.updatedAt = Date.now();
    saveStateLocalOnly(state);
    schedulePush();
  }

  // --- Выбор ближайшего незавершённого дня ---
  function pickInitialDay() {
    for (const w of P.weeks) {
      for (const d of w.days) {
        const allDone = d.rows.every((ex, i) => {
          const s = state.sets[`w${w.weekNum}d${d.dayNum}e${i}`];
          return s && Number(s.doneSets) >= ex.sets;
        });
        if (!allDone) {
          activeWeek = w.weekNum;
          activeDay = d.dayNum;
          return;
        }
      }
    }
  }

  // --- Таймер отдыха (на основе endTime, не сбивается при блокировке iPhone) ---
  function playBeep() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      [0, 0.22].forEach((offset) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = 880;
        gain.gain.setValueAtTime(0.15, ctx.currentTime + offset);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + offset + 0.16);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(ctx.currentTime + offset);
        osc.stop(ctx.currentTime + offset + 0.18);
      });
    } catch (_) {}
  }

  function startRestTimer(seconds) {
    const endTime = Date.now() + seconds * 1000;
    localStorage.setItem(TIMER_KEY, JSON.stringify({ endTime, beeped: false }));
    updateTimerUI();
    if (!timerInterval) {
      timerInterval = setInterval(updateTimerUI, 500);
    }
  }

  function stopRestTimer() {
    localStorage.removeItem(TIMER_KEY);
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
    }
    document.getElementById('restTimerBar').classList.add('hidden');
  }

  function addRestTime(sec) {
    try {
      const raw = JSON.parse(localStorage.getItem(TIMER_KEY) || 'null');
      if (!raw) return;
      raw.endTime = Math.max(Date.now(), raw.endTime) + sec * 1000;
      raw.beeped = false;
      localStorage.setItem(TIMER_KEY, JSON.stringify(raw));
      updateTimerUI();
    } catch (_) {}
  }

  function updateTimerUI() {
    const bar = document.getElementById('restTimerBar');
    const disp = document.getElementById('restTimerDisplay');
    let raw = null;
    try { raw = JSON.parse(localStorage.getItem(TIMER_KEY) || 'null'); } catch (_) {}
    if (!raw || !raw.endTime) {
      bar.classList.add('hidden');
      return;
    }
    const leftMs = raw.endTime - Date.now();
    if (leftMs <= 0) {
      disp.textContent = '00:00 — Пора!';
      bar.classList.remove('hidden');
      if (!raw.beeped) {
        raw.beeped = true;
        localStorage.setItem(TIMER_KEY, JSON.stringify(raw));
        playBeep();
        if (navigator.vibrate) navigator.vibrate([150, 80, 150]);
      }
      return;
    }
    const totalSec = Math.ceil(leftMs / 1000);
    const mm = String(Math.floor(totalSec / 60)).padStart(2, '0');
    const ss = String(totalSec % 60).padStart(2, '0');
    disp.textContent = `${mm}:${ss}`;
    bar.classList.remove('hidden');
  }

  // --- Бейджи блинов ---
  function renderPlateBadges(plates) {
    if (!plates || !plates.length) return '<span class="muted">Только гриф</span>';
    return plates.map((p) => {
      const cls = 'p-' + String(p.size).replace('.', '-');
      return `<span class="plate-badge ${cls}">${p.size} × ${p.count}</span>`;
    }).join('');
  }

  function openPlateModal(title, workWeight) {
    const bar = Number(state.settings.barWeight) || 20;
    const maxP = Number(state.settings.maxPlate) || 20;
    const step = Number(state.settings.step) || 2.5;
    const plan = P.getWarmupPlan(workWeight, bar, maxP, step);

    document.getElementById('plateModalTitle').textContent = title;
    document.getElementById('plateModalSub').textContent = `Рабочий: ${workWeight} кг | Гриф: ${bar} кг | Макс. блин: ${maxP} кг`;
    document.getElementById('plateModalBody').innerHTML = plan.map((s) => `
      <div class="warmup-row">
        <div>
          <div style="font-weight:700">${s.label} ${s.pct !== null ? `(${Math.round(s.pct * 100)}%)` : ''}</div>
          <div class="muted">${s.reps} повт. • На 1 сторону: <b>${s.perSide} кг</b></div>
          <div class="plates-wrap">${renderPlateBadges(s.plates)}</div>
        </div>
        <div style="font-size:18px;font-weight:800;white-space:nowrap">${s.weight} кг</div>
      </div>
    `).join('');
    document.getElementById('plateModal').classList.remove('hidden');
  }

  // --- Рендер Вкладки 1: Тренировка ---
  function renderWorkoutTab(root) {
    const wObj = P.weeks.find((w) => w.weekNum === activeWeek) || P.weeks[0];
    if (!wObj.days.find((d) => d.dayNum === activeDay)) activeDay = wObj.days[0].dayNum;
    const dIdx = wObj.days.findIndex((d) => d.dayNum === activeDay);
    const dObj = wObj.days[dIdx];
    const startDate = P.parseIsoDateUTC((state.settings && state.settings.startDate) || P.START_DATE_ISO);
    const dayDate = P.addDaysUTC(startDate, 7 * (wObj.weekNum - 1) + wObj.offsets[dIdx]);
    const dayName = P.DAY_NAMES[wObj.offsets[dIdx]];
    const estMin = P.estimateDayMinutes(dObj, wObj.weekNum);
    const dayKey = `w${wObj.weekNum}d${dObj.dayNum}`;
    const dayData = state.days[dayKey] || {};

    // Пилюли недель
    const weekPills = P.weeks.map((w) => {
      const weekDone = w.days.every((d) => d.rows.every((ex, i) => {
        const s = state.sets[`w${w.weekNum}d${d.dayNum}e${i}`];
        return s && Number(s.doneSets) >= ex.sets;
      }));
      return `<button class="pill ${w.weekNum === activeWeek ? 'active' : ''} ${weekDone ? 'done-dot' : ''}" data-week="${w.weekNum}">Н${w.weekNum}</button>`;
    }).join('');

    // Пилюли дней
    const dayPills = wObj.days.map((d, idx) => {
      const done = d.rows.every((ex, i) => {
        const s = state.sets[`w${wObj.weekNum}d${d.dayNum}e${i}`];
        return s && Number(s.doneSets) >= ex.sets;
      });
      const lbl = P.DAY_NAMES[wObj.offsets[idx]];
      return `<button class="pill ${d.dayNum === activeDay ? 'active' : ''} ${done ? 'done-dot' : ''}" data-day="${d.dayNum}">Д${d.dayNum} (${lbl})</button>`;
    }).join('');

    // Предупреждения по самочувствию
    const alerts = [];
    if (Number(dayData.sleep) > 0 && Number(dayData.sleep) < 6) {
      alerts.push('<div class="alert warn">😴 Сон &lt; 6 ч: держи RPE не выше 7 и убери 1 подход в базе.</div>');
    }
    const maxPain = Math.max(Number(dayData.painKnee) || 0, Number(dayData.painBack) || 0, Number(dayData.painWrist) || 0);
    if (maxPain >= 5) {
      alerts.push('<div class="alert danger">🛑 Боль ≥ 5/10: СТОП для проблемного движения сегодня!</div>');
    } else if (maxPain === 4) {
      alerts.push('<div class="alert warn">⚠️ Боль 4/10: снизь вес на −10% или упрости (жим ногами при боли в коленях убрать).</div>');
    }
    if (wObj.weekNum === 2 && dObj.dayNum === 3) {
      alerts.push('<div class="alert info">🎄 Пятница 01.01.2027 (Новый год) — перенеси эту тренировку на Сб или Вс.</div>');
    }

    let html = `
      <div class="pills-row">${weekPills}</div>
      <div class="pills-row">${dayPills}</div>
      <div class="card">
        <div class="day-summary" id="toggleWellnessBtn">
          <div>
            <div class="day-summary-title">Неделя ${wObj.weekNum}, День ${dObj.dayNum} (${dayName}, ${P.formatDateRu(dayDate)})</div>
            <div class="day-summary-sub">~${estMin} мин • Частота S/B/D: ${wObj.freq} • Блок ${wObj.block}</div>
          </div>
          <span class="btn-sm">${wellnessOpen ? 'Скрыть ▲' : 'Сон / Боль ▼'}</span>
        </div>
        ${alerts.join('')}
        <div class="wellness-body ${wellnessOpen ? '' : 'hidden'}" id="wellnessBody">
          <div class="grid-3">
            <div class="field"><label>Сон, ч</label><input type="number" step="0.5" inputmode="decimal" data-day-field="sleep" value="${dayData.sleep ?? ''}" placeholder="7.5" /></div>
            <div class="field"><label>Вес тела, кг</label><input type="number" step="0.1" inputmode="decimal" data-day-field="bw" value="${dayData.bw ?? ''}" placeholder="73.0" /></div>
            <div class="field"><label>Самочув. 1–5</label><input type="number" min="1" max="5" inputmode="numeric" data-day-field="mood" value="${dayData.mood ?? ''}" placeholder="4" /></div>
          </div>
          <div class="grid-3 mt-8">
            <div class="field"><label>Боль колени</label><input type="number" min="0" max="10" inputmode="numeric" data-day-field="painKnee" value="${dayData.painKnee ?? ''}" placeholder="0" /></div>
            <div class="field"><label>Боль поясн.</label><input type="number" min="0" max="10" inputmode="numeric" data-day-field="painBack" value="${dayData.painBack ?? ''}" placeholder="0" /></div>
            <div class="field"><label>Боль кисть</label><input type="number" min="0" max="10" inputmode="numeric" data-day-field="painWrist" value="${dayData.painWrist ?? ''}" placeholder="0" /></div>
          </div>
        </div>
      </div>
    `;

    dObj.rows.forEach((ex, exIdx) => {
      const sKey = `w${wObj.weekNum}d${dObj.dayNum}e${exIdx}`;
      const sData = state.sets[sKey] || {};
      const plannedKg = P.getPlannedWeight(state, wObj.weekNum, dObj.dayNum, exIdx);
      const doneSets = Number(sData.doneSets) || 0;
      const isDone = doneSets >= ex.sets;

      const curWeight = sData.weight ?? '';
      const curSets = sData.sets ?? '';
      const curReps = sData.reps ?? '';
      const curRpe = Number(sData.rpe) || 0;

      const effW = Number(curWeight) > 0 ? Number(curWeight) : 0;
      const effS = Number(curSets) > 0 ? Number(curSets) : 0;
      const effR = Number(curReps) > 0 ? Number(curReps) : 0;
      const tonnage = effW > 0 && effS > 0 && effR > 0 ? Math.round(effW * effS * effR) : null;
      const e1rm = ex.group !== 'Подсобка' ? P.calcE1RM(effW, effR, curRpe) : null;

      const rpeChoices = [6, 6.5, 7, 7.5, 8, 8.5, 9, 9.5, 10];
      const rpeBtns = rpeChoices.map((val) => {
        const isActive = curRpe === val;
        const isTarget = Number(ex.rpe) === val;
        const isOver = isActive && (val - Number(ex.rpe)) >= 1;
        return `<button class="rpe-btn ${isTarget ? 'target' : ''} ${isActive ? 'active' : ''} ${isOver ? 'over' : ''}" data-set-rpe="${exIdx}" data-val="${val}">${val}</button>`;
      }).join('');

      const dropLabel = ex.isBackoff && typeof ex.drop === 'number' ? `−${Math.round(ex.drop * 100)}% от топа` : null;
      const badgeText = plannedKg !== null
        ? `${ex.sets} × ${ex.reps} • ${plannedKg} кг (${dropLabel || `${Math.round(ex.pct * 1000) / 10}%`}) • RPE ${ex.rpe}`
        : `${ex.sets} × ${ex.reps} • по RPE ${ex.rpe}`;

      const plateBtnWeight = effW > 0 ? effW : (plannedKg || 60);

      html += `
        <div class="card ${isDone ? 'completed' : ''}">
          <div class="card-head">
            <div>
              <div class="ex-title">${ex.name}</div>
              <div class="ex-meta">Отдых: ${ex.rest} ${ex.isBackoff ? '• RTS Load Drop от топ-сета' : ''}</div>
              <div class="ex-plan-badge ${plannedKg === null ? 'acc' : ''}">${badgeText}</div>
            </div>
            ${plannedKg !== null ? `<button class="btn-sm" data-open-plates="${exIdx}" data-w="${plateBtnWeight}">💿 Блины</button>` : ''}
          </div>
          <div class="ex-cue">${ex.cue}</div>
          <div class="grid-3">
            <div class="field">
              <label>Вес факт, кг</label>
              <input type="number" step="0.5" inputmode="decimal" data-ex="${exIdx}" data-field="weight" value="${curWeight}" placeholder="${plannedKg !== null ? plannedKg : 'вес'}" />
            </div>
            <div class="field">
              <label>Подходов</label>
              <input type="number" min="0" inputmode="numeric" data-ex="${exIdx}" data-field="sets" value="${curSets}" placeholder="${ex.sets}" />
            </div>
            <div class="field">
              <label>Повторов</label>
              <input type="number" min="0" inputmode="numeric" data-ex="${exIdx}" data-field="reps" value="${curReps}" placeholder="${ex.reps}" />
            </div>
          </div>
          <div class="rpe-row">${rpeBtns}</div>
          <div class="field mt-8">
            <input type="text" data-ex="${exIdx}" data-field="note" value="${(sData.note || '').replace(/"/g, '&quot;')}" placeholder="Заметка по подходу..." />
          </div>
          <div class="card-actions">
            <div class="stats-mini">
              ${tonnage ? `Тоннаж: <b>${tonnage} кг</b>` : 'Тоннаж: —'}
              ${e1rm ? ` • e1RM: <b>${e1rm} кг</b>` : ''}
            </div>
            <button class="btn ${isDone ? 'btn-green' : ''}" data-log-set="${exIdx}" data-rest="${ex.restSec || 90}">
              ${isDone ? `✓ Выполнено (${doneSets}/${ex.sets})` : `+ Подход (${doneSets}/${ex.sets})`}
            </button>
          </div>
        </div>
      `;
    });

    root.innerHTML = html;

    // Обработчики
    root.querySelectorAll('[data-week]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeWeek = Number(btn.dataset.week);
        activeDay = 1;
        render();
      });
    });
    root.querySelectorAll('[data-day]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeDay = Number(btn.dataset.day);
        render();
      });
    });
    document.getElementById('toggleWellnessBtn').addEventListener('click', () => {
      wellnessOpen = !wellnessOpen;
      render();
    });

    root.querySelectorAll('[data-day-field]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const f = inp.dataset.dayField;
        const val = inp.value === '' ? null : Number(inp.value);
        const cur = state.days[dayKey] || {};
        state.days[dayKey] = { ...cur, [f]: val, updatedAt: Date.now() };
        touchState();
        render();
      });
    });

    root.querySelectorAll('[data-ex]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const idx = Number(inp.dataset.ex);
        const f = inp.dataset.field;
        const key = `w${wObj.weekNum}d${dObj.dayNum}e${idx}`;
        const cur = state.sets[key] || {};
        const val = f === 'note' ? inp.value : (inp.value === '' ? null : Number(inp.value));
        state.sets[key] = { ...cur, [f]: val, updatedAt: Date.now() };
        touchState();
        render();
      });
    });

    root.querySelectorAll('[data-set-rpe]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.setRpe);
        const val = Number(btn.dataset.val);
        const key = `w${wObj.weekNum}d${dObj.dayNum}e${idx}`;
        const cur = state.sets[key] || {};
        state.sets[key] = { ...cur, rpe: cur.rpe === val ? null : val, updatedAt: Date.now() };
        touchState();
        render();
      });
    });

    root.querySelectorAll('[data-log-set]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.logSet);
        const restSec = Number(btn.dataset.rest) || 90;
        const ex = dObj.rows[idx];
        const key = `w${wObj.weekNum}d${dObj.dayNum}e${idx}`;
        const cur = state.sets[key] || {};
        const nextDone = (Number(cur.doneSets) || 0) >= ex.sets ? 0 : (Number(cur.doneSets) || 0) + 1;
        const planned = P.getPlannedWeight(state, wObj.weekNum, dObj.dayNum, idx);

        state.sets[key] = {
          ...cur,
          weight: cur.weight ?? (planned !== null ? planned : null),
          sets: nextDone > 0 ? nextDone : null,
          reps: cur.reps ?? ex.reps,
          rpe: cur.rpe ?? ex.rpe,
          doneSets: nextDone,
          updatedAt: Date.now()
        };
        touchState();
        if (nextDone > 0) startRestTimer(restSec);
        render();
      });
    });

    root.querySelectorAll('[data-open-plates]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.openPlates);
        const w = Number(btn.dataset.w) || 60;
        openPlateModal(dObj.rows[idx].name, w);
      });
    });
  }

  // --- Рендер Вкладки 2: Калькулятор разминки и блинов ---
  function renderWarmupTab(root) {
    const bar = Number(state.settings.barWeight) || 20;
    const maxP = Number(state.settings.maxPlate) || 20;
    const step = Number(state.settings.step) || 2.5;
    const plan = P.getWarmupPlan(warmupWeight, bar, maxP, step);

    root.innerHTML = `
      <div class="card">
        <h3 class="section-title">Калькулятор разминки и блинов</h3>
        <div class="grid-3">
          <div class="field">
            <label>Рабочий вес, кг</label>
            <input type="number" step="2.5" inputmode="decimal" id="wuWorkInput" value="${warmupWeight}" />
          </div>
          <div class="field">
            <label>Гриф, кг</label>
            <input type="number" step="2.5" inputmode="decimal" id="wuBarInput" value="${bar}" />
          </div>
          <div class="field">
            <label>Макс. блин</label>
            <select id="wuMaxPlateSelect">
              <option value="20" ${maxP === 20 ? 'selected' : ''}>20 кг</option>
              <option value="25" ${maxP === 25 ? 'selected' : ''}>25 кг</option>
            </select>
          </div>
        </div>
        <div class="pills-row mt-12">
          ${[60, 80, 100, 110, 120, 130, 140, 150, 170].map((v) =>
            `<button class="pill ${warmupWeight === v ? 'active' : ''}" data-wu-preset="${v}">${v} кг</button>`
          ).join('')}
        </div>
      </div>

      <div class="card">
        ${plan.map((s) => `
          <div class="warmup-row">
            <div>
              <div style="font-weight:700">${s.label} ${s.pct !== null ? `(${Math.round(s.pct * 100)}%)` : ''}</div>
              <div class="muted">${s.reps} повт. • На сторону: <b>${s.perSide} кг</b></div>
              <div class="plates-wrap">${renderPlateBadges(s.plates)}</div>
            </div>
            <div style="font-size:18px;font-weight:800;white-space:nowrap">${s.weight} кг</div>
          </div>
        `).join('')}
      </div>
    `;

    document.getElementById('wuWorkInput').addEventListener('input', (e) => {
      warmupWeight = Number(e.target.value) || 0;
      render();
    });
    document.getElementById('wuBarInput').addEventListener('change', (e) => {
      state.settings.barWeight = Number(e.target.value) || 20;
      state.settings.updatedAt = Date.now();
      touchState();
      render();
    });
    document.getElementById('wuMaxPlateSelect').addEventListener('change', (e) => {
      state.settings.maxPlate = Number(e.target.value) || 20;
      state.settings.updatedAt = Date.now();
      touchState();
      render();
    });
    root.querySelectorAll('[data-wu-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        warmupWeight = Number(btn.dataset.wuPreset);
        render();
      });
    });
  }

  // --- Рендер Вкладки 3: Прогресс и Замеры ---
  function renderProgressTab(root) {
    const eff = P.getEffectiveE1RM(state);
    let bestS = 0, bestB = 0, bestSD = 0, bestCD = 0;

    const weekRowsHtml = P.weeks.map((w) => {
      const b = P.getWeekBestE1RM(state, w.weekNum);
      if (b.S > bestS) bestS = b.S;
      if (b.BP > bestB) bestB = b.BP;
      if (b.SD > bestSD) bestSD = b.SD;
      if (b.CD > bestCD) bestCD = b.CD;
      const sum = b.S > 0 && b.BP > 0 && b.SD > 0 ? Math.round((b.S + b.BP + b.SD) * 10) / 10 : '—';

      let ton = 0;
      let bwSum = 0, bwCnt = 0, slSum = 0, slCnt = 0;
      w.days.forEach((d) => {
        const dd = state.days[`w${w.weekNum}d${d.dayNum}`];
        if (dd && Number(dd.bw) > 0) { bwSum += Number(dd.bw); bwCnt++; }
        if (dd && Number(dd.sleep) > 0) { slSum += Number(dd.sleep); slCnt++; }
        d.rows.forEach((ex, i) => {
          const s = state.sets[`w${w.weekNum}d${d.dayNum}e${i}`];
          if (s && Number(s.weight) > 0 && Number(s.sets) > 0 && Number(s.reps) > 0) {
            ton += Number(s.weight) * Number(s.sets) * Number(s.reps);
          }
        });
      });

      return `
        <tr>
          <td><b>Н${w.weekNum}</b></td>
          <td>${b.S || '—'}</td>
          <td>${b.BP || '—'}</td>
          <td>${b.SD || '—'}</td>
          <td><b>${sum}</b></td>
          <td>${ton ? Math.round(ton) : '—'}</td>
          <td>${bwCnt ? (bwSum / bwCnt).toFixed(1) : '—'}</td>
          <td>${slCnt ? (slSum / slCnt).toFixed(1) : '—'}</td>
        </tr>
      `;
    }).join('');

    const curS = bestS || eff.b1.S;
    const curB = bestB || eff.b1.B;
    const curSD = bestSD || eff.b1.SD;
    const curSum = Math.round((curS + curB + curSD) * 10) / 10;
    const startSum = eff.b1.S + eff.b1.B + eff.b1.SD;
    const diffSum = Math.round((curSum - startSum) * 10) / 10;

    const measKeys = ['start', ...P.weeks.map((w) => `w${w.weekNum}`)];
    const measLabels = ['Старт', ...P.weeks.map((w) => `Неделя ${w.weekNum}`)];

    root.innerHTML = `
      <div class="kpi-grid">
        <div class="kpi-box">
          <div class="kpi-lbl">Присед (лучший e1RM)</div>
          <div class="kpi-val">${bestS || '—'} кг</div>
          <div class="kpi-sub">Старт Б1: ${eff.b1.S} • Б2: ${eff.b2.S}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-lbl">Жим (лучший e1RM)</div>
          <div class="kpi-val">${bestB || '—'} кг</div>
          <div class="kpi-sub">Старт Б1: ${eff.b1.B} • Б2: ${eff.b2.B}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-lbl">Сумо (лучший e1RM)</div>
          <div class="kpi-val">${bestSD || '—'} кг</div>
          <div class="kpi-sub">Старт Б1: ${eff.b1.SD} • Б2: ${eff.b2.SD}</div>
        </div>
        <div class="kpi-box">
          <div class="kpi-lbl">Сумма SBD</div>
          <div class="kpi-val">${curSum} кг</div>
          <div class="kpi-sub">${diffSum >= 0 ? '+' : ''}${diffSum} кг к старту (${startSum})</div>
        </div>
      </div>

      <div class="card">
        <h3 class="section-title">Недели Н1–Н8</h3>
        <div class="table-scroll">
          <table class="mini-table">
            <thead>
              <tr><th>Нед</th><th>S</th><th>B</th><th>SD</th><th>Сумма</th><th>Тонн.</th><th>Вес</th><th>Сон</th></tr>
            </thead>
            <tbody>${weekRowsHtml}</tbody>
          </table>
        </div>
      </div>

      <div class="card">
        <h3 class="section-title">Замеры тела (цель 75–77 кг)</h3>
        <div class="field">
          <label>Период замера</label>
          <select id="measSelect">
            ${measKeys.map((k, idx) => `<option value="${k}">${measLabels[idx]}</option>`).join('')}
          </select>
        </div>
        <div id="measFormWrap" class="mt-12"></div>
      </div>
    `;

    const measSelect = document.getElementById('measSelect');
    function renderMeasForm() {
      const k = measSelect.value;
      const m = state.measurements[k] || {};
      document.getElementById('measFormWrap').innerHTML = `
        <div class="grid-3">
          <div class="field"><label>Вес утром, кг</label><input type="number" step="0.1" inputmode="decimal" data-m="bw" value="${m.bw ?? ''}" /></div>
          <div class="field"><label>Талия, см</label><input type="number" step="0.5" inputmode="decimal" data-m="waist" value="${m.waist ?? ''}" /></div>
          <div class="field"><label>Грудь, см</label><input type="number" step="0.5" inputmode="decimal" data-m="chest" value="${m.chest ?? ''}" /></div>
        </div>
        <div class="grid-3 mt-8">
          <div class="field"><label>Бицепс, см</label><input type="number" step="0.5" inputmode="decimal" data-m="biceps" value="${m.biceps ?? ''}" /></div>
          <div class="field"><label>Бедро, см</label><input type="number" step="0.5" inputmode="decimal" data-m="thigh" value="${m.thigh ?? ''}" /></div>
          <div class="field"><label>Фото (да/нет)</label><input type="text" data-m="photo" value="${m.photo || ''}" placeholder="да" /></div>
        </div>
        <div class="field mt-8">
          <label>Комментарий</label>
          <input type="text" data-m="comment" value="${(m.comment || '').replace(/"/g, '&quot;')}" />
        </div>
      `;
      document.querySelectorAll('[data-m]').forEach((inp) => {
        inp.addEventListener('change', () => {
          const f = inp.dataset.m;
          const isText = f === 'photo' || f === 'comment';
          const val = isText ? inp.value : (inp.value === '' ? null : Number(inp.value));
          const prev = state.measurements[k] || {};
          state.measurements[k] = { ...prev, [f]: val, updatedAt: Date.now() };
          touchState();
        });
      });
    }
    measSelect.addEventListener('change', renderMeasForm);
    renderMeasForm();
  }

  // --- Рендер Вкладки 4: Синхронизация и Настройки ---
  function renderSyncTab(root) {
    const eff = P.getEffectiveE1RM(state);
    const st = state.settings;

    let pcWizardHtml = '';
    if (isLocalPC) {
      pcWizardHtml = `
        <div class="card">
          <h3 class="section-title">1. Подключение iPhone (облако 24/7)</h3>
          <p class="muted">ПК может быть выключен, пока ты в зале. Данные с iPhone сохраняются в твой приватный <b>Secret Gist</b> на GitHub, а при включении ПК сами записываются в <code>Дневник_SBD_8_недель.xlsx</code>.</p>
          <div class="mt-8">
            <a class="btn btn-ghost" style="width:100%;text-decoration:none" target="_blank" rel="noopener"
               href="https://github.com/settings/tokens/new?scopes=repo,gist&description=SBD%20Tracker">
              🔑 1. Создать бесплатный токен GitHub (repo + gist)
            </a>
          </div>
          <div class="field mt-12">
            <label>2. Вставь токен GitHub (ghp_...)</label>
            <input type="password" id="ghTokenInput" placeholder="ghp_xxxxxxxxxxxxxxxxxxxx" />
          </div>
          <button id="deployCloudBtn" class="btn mt-8" style="width:100%">🚀 Развернуть облако + QR для iPhone</button>
          <div id="deployMsg" class="mt-8"></div>
          <div id="qrArea" class="mt-12"></div>
        </div>

        <div class="card">
          <h3 class="section-title">2. Интеграция с Windows и Excel</h3>
          <div class="grid-2">
            <button id="toggleAutostartBtn" class="btn ${pcStatus.autostartEnabled ? 'btn-green' : 'btn-ghost'}">
              ${pcStatus.autostartEnabled ? '✅ Автозапуск ВКЛ' : '⚡ Включить автозапуск'}
            </button>
            <button id="importExcelBtn" class="btn btn-ghost">📥 Считать правки из Excel</button>
          </div>
          ${pcStatus.excelPending ? '<div class="alert warn mt-8">⚠️ Файл Excel сейчас открыт — закрой его, и данные допишутся автоматически.</div>' : ''}
        </div>
      `;
    } else {
      pcWizardHtml = `
        <div class="card">
          <h3 class="section-title">Подключение на iPhone</h3>
          <div class="alert info">
            <b>Чтобы приложение работало без интернета с иконки:</b><br/>
            Открой сайт в Safari с QR-кода → нажми <b>Поделиться (квадрат со стрелкой) → На экран «Домой»</b>.
          </div>
          <div class="field mt-12">
            <label>Ключ подключения (если переносишь вручную)</label>
            <input type="text" id="manualPairInput" placeholder="Вставь ключ с ПК" />
          </div>
          <button id="applyPairBtn" class="btn btn-ghost mt-8" style="width:100%">🔗 Подключить по ключу</button>
          <div class="muted mt-8">
            Статус облака: ${cloudCfg ? '<b>Подключено к Secret Gist</b>' : '<b>Не подключено</b>'}
            ${syncMsg ? `<br/>Сообщение: ${syncMsg}` : ''}
          </div>
        </div>
      `;
    }

    root.innerHTML = `
      <div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px">
          <div>
            <div style="font-weight:700">Состояние синхронизации</div>
            <div class="muted">${syncState === 'ok' ? 'Всё актуально' : (syncState === 'offline' ? 'Офлайн — ждём сеть' : (syncMsg || 'Готово к работе'))}</div>
          </div>
          <button id="syncNowBtn" class="btn">🔄 Синхр.</button>
        </div>
      </div>

      ${pcWizardHtml}

      <div class="card">
        <h3 class="section-title">Базовые e1RM (Блок 1 и Блок 2)</h3>
        <div class="grid-2">
          <div class="field"><label>Присед Б1 (кг)</label><input type="number" step="0.5" inputmode="decimal" data-b1="S" value="${eff.b1.S}" /></div>
          <div class="field"><label>Жим Б1 (кг)</label><input type="number" step="0.5" inputmode="decimal" data-b1="B" value="${eff.b1.B}" /></div>
          <div class="field"><label>Сумо Б1 (кг)</label><input type="number" step="0.5" inputmode="decimal" data-b1="SD" value="${eff.b1.SD}" /></div>
          <div class="field"><label>Классика Б1 (кг)</label><input type="number" step="0.5" inputmode="decimal" data-b1="CD" value="${eff.b1.CD}" /></div>
        </div>
        <div class="muted mt-12">Расчёт Блока 2 (или впиши ручную замену):</div>
        <div class="grid-2 mt-8">
          <div class="field"><label>Присед Б2 (авто: ${eff.b2.S})</label><input type="number" step="0.5" inputmode="decimal" data-m2="S" value="${st.manualB2 && st.manualB2.S ? st.manualB2.S : ''}" placeholder="${eff.b2.S}" /></div>
          <div class="field"><label>Жим Б2 (авто: ${eff.b2.B})</label><input type="number" step="0.5" inputmode="decimal" data-m2="B" value="${st.manualB2 && st.manualB2.B ? st.manualB2.B : ''}" placeholder="${eff.b2.B}" /></div>
          <div class="field"><label>Сумо Б2 (авто: ${eff.b2.SD})</label><input type="number" step="0.5" inputmode="decimal" data-m2="SD" value="${st.manualB2 && st.manualB2.SD ? st.manualB2.SD : ''}" placeholder="${eff.b2.SD}" /></div>
          <div class="field"><label>Классика Б2 (авто: ${eff.b2.CD})</label><input type="number" step="0.5" inputmode="decimal" data-m2="CD" value="${st.manualB2 && st.manualB2.CD ? st.manualB2.CD : ''}" placeholder="${eff.b2.CD}" /></div>
        </div>
        <div class="grid-2 mt-8">
          <div class="field"><label>Дата старта (Пн Н1)</label><input type="date" id="startDateInp" value="${st.startDate || P.START_DATE_ISO}" /></div>
          <div class="field"><label>Шаг округления, кг</label><input type="number" step="0.5" inputmode="decimal" id="stepInp" value="${eff.step}" /></div>
        </div>
      </div>

      <div class="card">
        <h3 class="section-title">Резервная копия (JSON)</h3>
        <div class="grid-2">
          <button id="exportJsonBtn" class="btn btn-ghost">⬇️ Скачать JSON</button>
          <label class="btn btn-ghost" style="text-align:center">
            ⬆️ Загрузить JSON
            <input type="file" id="importJsonFile" accept=".json,application/json" class="hidden" />
          </label>
        </div>
      </div>
    `;

    document.getElementById('syncNowBtn').addEventListener('click', () => syncWithServerOrCloud(true));

    if (isLocalPC) {
      async function loadQr() {
        try {
          const r = await fetch('/api/qr', { cache: 'no-store' });
          const d = await r.json();
          if (d && d.configured) {
            renderQrBlock(d);
          }
        } catch (_) {}
      }

      async function renderQrBlock(d) {
        const area = document.getElementById('qrArea');
        if (!area) return;
        area.innerHTML = `
          <div class="alert info">Ссылка для iPhone: <a href="${d.connectUrl}" target="_blank" style="color:#fff">${d.pagesUrl}</a></div>
          <div style="text-align:center">
            <div class="qr-box">${d.qrSvg}</div>
          </div>
          <div id="pagesStatusBox" class="muted">Проверяем готовность GitHub Pages...</div>
          <div class="grid-2 mt-8">
            <button id="checkPagesBtn" class="btn btn-ghost">🔍 Проверить сайт</button>
            <button id="copyPairBtn" class="btn btn-ghost">📋 Скопировать ключ</button>
          </div>
        `;
        document.getElementById('copyPairBtn').addEventListener('click', () => {
          navigator.clipboard && navigator.clipboard.writeText(d.pairKey);
          document.getElementById('copyPairBtn').textContent = '✅ Скопировано';
        });
        async function checkPages() {
          const box = document.getElementById('pagesStatusBox');
          try {
            const cr = await fetch('/api/check-pages', { cache: 'no-store' });
            const cd = await cr.json();
            if (cd.ok) {
              box.innerHTML = '<span style="color:#6ee7b7;font-weight:700">✅ Сайт готов для iPhone (HTTP 200) — можно сканировать QR!</span>';
            } else {
              box.innerHTML = '⏳ GitHub Pages ещё собирается (обычно 30–90 сек)... нажми «Проверить сайт» через минуту.';
            }
          } catch (_) {}
        }
        document.getElementById('checkPagesBtn').addEventListener('click', checkPages);
        checkPages();
      }

      loadQr();

      document.getElementById('deployCloudBtn').addEventListener('click', async () => {
        const tok = document.getElementById('ghTokenInput').value.trim();
        const msg = document.getElementById('deployMsg');
        msg.innerHTML = '<div class="alert info">⏳ Создаём репозиторий, Secret Gist и загружаем приложение...</div>';
        try {
          const res = await fetch('/api/setup-github', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: tok })
          });
          const data = await res.json();
          if (!data.ok) throw new Error(data.error || 'Ошибка настройки');
          if (data.status) pcStatus = data.status;
          msg.innerHTML = '<div class="alert info">✅ Облако развёрнуто!</div>';
          renderQrBlock(data);
        } catch (e) {
          msg.innerHTML = `<div class="alert danger">❌ ${e.message}</div>`;
        }
      });

      document.getElementById('toggleAutostartBtn').addEventListener('click', async () => {
        const res = await fetch('/api/toggle-autostart', { method: 'POST' });
        const data = await res.json();
        if (data.status) pcStatus = data.status;
        render();
      });

      document.getElementById('importExcelBtn').addEventListener('click', async () => {
        const res = await fetch('/api/import-excel', { method: 'POST' });
        const data = await res.json();
        if (data.state) saveStateLocalOnly(data.state);
        alert(`Импорт из Excel завершён. Изменённых блоков: ${data.changedCount || 0}`);
        render();
      });
    } else {
      document.getElementById('applyPairBtn').addEventListener('click', () => {
        const key = document.getElementById('manualPairInput').value.trim();
        const decoded = decodePairKey(key);
        if (!decoded) {
          alert('Неверный формат ключа подключения');
          return;
        }
        saveCloudCfg(decoded);
        syncWithServerOrCloud(false);
      });
    }

    root.querySelectorAll('[data-b1]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const k = inp.dataset.b1;
        state.settings.b1[k] = Number(inp.value) || P.INITIAL_E1RM[k];
        state.settings.updatedAt = Date.now();
        touchState();
        render();
      });
    });

    root.querySelectorAll('[data-m2]').forEach((inp) => {
      inp.addEventListener('change', () => {
        const k = inp.dataset.m2;
        if (!state.settings.manualB2) state.settings.manualB2 = {};
        state.settings.manualB2[k] = inp.value === '' ? null : Number(inp.value);
        state.settings.updatedAt = Date.now();
        touchState();
        render();
      });
    });

    document.getElementById('startDateInp').addEventListener('change', (e) => {
      state.settings.startDate = e.target.value || P.START_DATE_ISO;
      state.settings.updatedAt = Date.now();
      touchState();
    });

    document.getElementById('stepInp').addEventListener('change', (e) => {
      state.settings.step = Number(e.target.value) || P.STEP;
      state.settings.updatedAt = Date.now();
      touchState();
      render();
    });

    document.getElementById('exportJsonBtn').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `sbd_backup_${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
    });

    document.getElementById('importJsonFile').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          const merged = mergeStates(state, parsed);
          merged.updatedAt = Date.now();
          saveStateLocalOnly(merged);
          schedulePush();
          render();
          alert('Бэкап загружен и объединён!');
        } catch (_) {
          alert('Не удалось прочитать JSON-файл');
        }
      };
      reader.readAsText(file);
    });
  }

  function render() {
    const root = document.getElementById('appMain');
    document.querySelectorAll('.tab-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.tab === activeTab);
    });

    if (activeTab === 'workout') renderWorkoutTab(root);
    else if (activeTab === 'warmup') renderWarmupTab(root);
    else if (activeTab === 'progress') renderProgressTab(root);
    else if (activeTab === 'sync') renderSyncTab(root);
  }

  // --- Инициализация ---
  checkHashConnect();
  pickInitialDay();
  updateSyncPill();
  render();

  document.querySelectorAll('.tab-btn').forEach((b) => {
    b.addEventListener('click', () => {
      activeTab = b.dataset.tab;
      render();
    });
  });

  document.getElementById('headerSyncBtn').addEventListener('click', () => syncWithServerOrCloud(true));
  document.getElementById('timerAddBtn').addEventListener('click', () => addRestTime(30));
  document.getElementById('timerStopBtn').addEventListener('click', stopRestTimer);
  document.getElementById('plateModalCloseBtn').addEventListener('click', () => document.getElementById('plateModal').classList.add('hidden'));
  document.getElementById('plateModalCloseBg').addEventListener('click', () => document.getElementById('plateModal').classList.add('hidden'));

  // Восстановление активного таймера отдыха
  try {
    const rawTimer = JSON.parse(localStorage.getItem(TIMER_KEY) || 'null');
    if (rawTimer && rawTimer.endTime) {
      updateTimerUI();
      timerInterval = setInterval(updateTimerUI, 500);
    }
  } catch (_) {}

  window.addEventListener('online', () => syncWithServerOrCloud(true));
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      updateTimerUI();
      syncWithServerOrCloud(false);
    }
  });

  if ('serviceWorker' in navigator && (window.location.protocol === 'https:' || isLocalPC)) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  syncWithServerOrCloud(false);
})();
