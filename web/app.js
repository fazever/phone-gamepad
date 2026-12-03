(() => {
  "use strict";

  // 与 server.py 的 BUTTON_MAP 严格一致的位掩码
  const BUTTON_BIT = {
    DPAD_UP: 0x0001,
    DPAD_DOWN: 0x0002,
    DPAD_LEFT: 0x0004,
    DPAD_RIGHT: 0x0008,
    START: 0x0010,
    BACK: 0x0020,
    LS: 0x0040,
    RS: 0x0080,
    LB: 0x0100,
    RB: 0x0200,
    GUIDE: 0x0400,
    A: 0x1000,
    B: 0x2000,
    X: 0x4000,
    Y: 0x8000,
  };

  const STORAGE_KEY = "phone_gamepad_v2";

  // 内置 3 套通用布局预设（百分比坐标，适配任意横屏分辨率）
  const DEFAULT_PRESETS = {
    standard: {
      lt:          { x: 9,  y: 14, scale: 1.0, opacity: 1.0 },
      lb:          { x: 20, y: 14, scale: 1.0, opacity: 1.0 },
      rb:          { x: 80, y: 14, scale: 1.0, opacity: 1.0 },
      rt:          { x: 91, y: 14, scale: 1.0, opacity: 1.0 },
      leftStick:   { x: 18, y: 60, scale: 1.0, opacity: 1.0 },
      dpad:        { x: 18, y: 60, scale: 1.0, opacity: 1.0 },
      rightStick:  { x: 64, y: 66, scale: 1.0, opacity: 1.0 },
      abxy:        { x: 84, y: 58, scale: 1.0, opacity: 1.0 },
      stickClicks: { x: 47, y: 74, scale: 0.95, opacity: 0.9 },
      menuBtns:    { x: 47, y: 88, scale: 0.95, opacity: 0.9 },
    },
    compact: {
      lt:          { x: 9,  y: 14, scale: 1.0, opacity: 1.0 },
      lb:          { x: 20, y: 14, scale: 1.0, opacity: 1.0 },
      rb:          { x: 80, y: 14, scale: 1.0, opacity: 1.0 },
      rt:          { x: 91, y: 14, scale: 1.0, opacity: 1.0 },
      leftStick:   { x: 19, y: 60, scale: 1.08, opacity: 1.0 },
      dpad:        { x: 19, y: 60, scale: 1.08, opacity: 1.0 },
      rightStick:  { x: 64, y: 66, scale: 1.0, opacity: 1.0, hidden: true },
      abxy:        { x: 82, y: 58, scale: 1.12, opacity: 1.0 },
      stickClicks: { x: 50, y: 74, scale: 0.9, opacity: 0.9, hidden: true },
      menuBtns:    { x: 50, y: 88, scale: 0.95, opacity: 0.9 },
    },
    racing: {
      lt:          { x: 10, y: 58, scale: 1.1, opacity: 1.0 },
      lb:          { x: 20, y: 14, scale: 0.95, opacity: 0.9 },
      rb:          { x: 80, y: 14, scale: 0.95, opacity: 0.9 },
      rt:          { x: 90, y: 58, scale: 1.1, opacity: 1.0 },
      leftStick:   { x: 26, y: 62, scale: 1.0, opacity: 1.0 },
      dpad:        { x: 26, y: 62, scale: 1.0, opacity: 1.0 },
      rightStick:  { x: 62, y: 68, scale: 0.9, opacity: 0.85, hidden: true },
      abxy:        { x: 75, y: 60, scale: 0.95, opacity: 0.95 },
      stickClicks: { x: 50, y: 74, scale: 0.9, opacity: 0.8, hidden: true },
      menuBtns:    { x: 50, y: 88, scale: 0.95, opacity: 0.9 },
    },
  };

  const DEFAULT_ANALOG_TRIGGERS = {
    standard: false,
    compact: false,
    racing: true,
  };

  function deepClone(obj) {
    return JSON.parse(JSON.stringify(obj));
  }

  function loadConfig() {
    const defaults = {
      preset: "standard",
      leftMode: "stick", // "stick" | "dpad"
      floatingStick: false,
      analogTriggersByPreset: { ...DEFAULT_ANALOG_TRIGGERS },
      haptic: true,
      gyro: { mode: "off", sensitivity: 1.5, invX: false, invY: false },
      layouts: deepClone(DEFAULT_PRESETS),
      macros: [],
    };
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaults;
      const saved = JSON.parse(raw);
      delete saved.analogTriggers;
      return {
        ...defaults,
        ...saved,
        analogTriggersByPreset: {
          ...DEFAULT_ANALOG_TRIGGERS,
          ...(saved.analogTriggersByPreset || {}),
        },
        gyro: { ...defaults.gyro, ...(saved.gyro || {}) },
        layouts: {
          standard: { ...DEFAULT_PRESETS.standard, ...(saved.layouts?.standard || {}) },
          compact: { ...DEFAULT_PRESETS.compact, ...(saved.layouts?.compact || {}) },
          racing: { ...DEFAULT_PRESETS.racing, ...(saved.layouts?.racing || {}) },
        },
        macros: Array.isArray(saved.macros) ? saved.macros : [],
      };
    } catch (_) {
      return defaults;
    }
  }

  const config = loadConfig();
  function isAnalogTriggers() {
    return Boolean(config.analogTriggersByPreset[config.preset]);
  }
  function saveConfig() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(config));
    } catch (_) {}
  }

  // ---------- 核心输入状态（引用计数 + 多源合并 + 14字节二进制帧） ----------
  const buttonRef = {};
  for (const k of Object.keys(BUTTON_BIT)) buttonRef[k] = 0;

  const stickInput = { lx: 0, ly: 0, rx: 0, ry: 0 };
  const dpadStick = { lx: 0, ly: 0 };
  const gyroStick = { x: 0, y: 0 };
  const triggerSources = {
    lt: { direct: 0, macroCount: 0 },
    rt: { direct: 0, macroCount: 0 },
  };

  const frameBuf = new ArrayBuffer(14);
  const frameView = new DataView(frameBuf);
  let frameSeq = 0;
  let dirty = false;
  let rafScheduled = false;

  let ws = null;
  let connected = false;
  let editingLayout = false;
  let wakeLock = null;
  let pairingCode = "";
  let resettingInput = false;
  const inputReleases = new Set();

  function acceptsInput() {
    return connected && !editingLayout && !document.hidden;
  }

  function releaseAllInput() {
    resettingInput = true;
    try {
      for (const release of inputReleases) release();
      gyroStick.x = 0;
      gyroStick.y = 0;
    } finally {
      resettingInput = false;
    }
    markDirty(true);
  }

  const connDot = document.getElementById("conn-dot");
  const connText = document.getElementById("conn-text");
  const pingText = document.getElementById("ping-text");
  const padCanvas = document.getElementById("pad-canvas");

  function vibrate(ms) {
    if (config.haptic && navigator.vibrate) {
      navigator.vibrate(ms);
    }
  }

  function clamp(v, min, max) {
    return v < min ? min : v > max ? max : v;
  }

  function pressRef(key, delta) {
    if (key === "LT" || key === "RT") {
      const t = key.toLowerCase();
      triggerSources[t].macroCount = Math.max(0, triggerSources[t].macroCount + delta);
      return;
    }
    if (!(key in buttonRef)) return;
    buttonRef[key] = Math.max(0, buttonRef[key] + delta);
  }

  function markDirty(immediate = false) {
    dirty = true;
    if (resettingInput) return;
    if (immediate) {
      flushFrame();
    } else if (!rafScheduled) {
      rafScheduled = true;
      requestAnimationFrame(() => {
        rafScheduled = false;
        if (dirty) flushFrame();
      });
    }
  }

  function flushFrame() {
    dirty = false;
    if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return;

    let mask = 0;
    for (const [name, bit] of Object.entries(BUTTON_BIT)) {
      if (buttonRef[name] > 0) mask |= bit;
    }

    let lx = stickInput.lx + dpadStick.lx;
    let ly = stickInput.ly + dpadStick.ly;
    let rx = stickInput.rx;
    let ry = stickInput.ry;

    if (config.gyro.mode === "left") {
      lx += gyroStick.x;
      ly += gyroStick.y;
    } else if (config.gyro.mode === "right") {
      rx += gyroStick.x;
      ry += gyroStick.y;
    }

    lx = clamp(lx, -1, 1);
    ly = clamp(ly, -1, 1);
    rx = clamp(rx, -1, 1);
    ry = clamp(ry, -1, 1);

    const lt = clamp(Math.max(triggerSources.lt.direct, Number(triggerSources.lt.macroCount > 0)), 0, 1);
    const rt = clamp(Math.max(triggerSources.rt.direct, Number(triggerSources.rt.macroCount > 0)), 0, 1);

    frameView.setUint16(0, mask, true);
    frameView.setInt16(2, Math.round(lx * 32767), true);
    frameView.setInt16(4, Math.round(ly * 32767), true);
    frameView.setInt16(6, Math.round(rx * 32767), true);
    frameView.setInt16(8, Math.round(ry * 32767), true);
    frameView.setUint8(10, Math.round(lt * 255));
    frameView.setUint8(11, Math.round(rt * 255));
    frameView.setUint16(12, (++frameSeq) & 0xffff, true);

    ws.send(frameBuf);
  }

  // ---------- WebSocket 连接 ----------
  function connect() {
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.binaryType = "arraybuffer";

    let retry = true;

    ws.onmessage = (ev) => {
      if (typeof ev.data !== "string") return;
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "pong") {
          const rtt = Math.max(1, Math.round(performance.now() - msg.t));
          pingText.textContent = `${rtt} ms`;
        } else if (msg.type === "rumble") {
          const strength = Math.max(msg.large || 0, msg.small || 0);
          if (strength > 20) vibrate(Math.min(120, Math.round(strength / 2.2)));
        } else if (msg.type === "pair") {
          pairingCode ||= (window.prompt("请输入电脑上显示的手柄配对码") || "").trim();
          if (!pairingCode) {
            retry = false;
            connText.textContent = "刷新页面重新配对";
            ws.close();
          } else {
            ws.send(JSON.stringify({ type: "pair", code: pairingCode }));
          }
        } else if (msg.type === "hello") {
          releaseAllInput();
          connected = true;
          connDot.classList.add("ok");
          connText.textContent = msg.dry_run ? "演示模式(缺驱动)" :
            (location.hostname === "localhost" || location.hostname === "127.0.0.1") ? "USB 已连接" : "Wi-Fi 已连接";
          markDirty(true);
        }
      } catch (_) {}
    };

    ws.onclose = (event) => {
      connected = false;
      releaseAllInput();
      connDot.classList.remove("ok");
      pingText.textContent = "-- ms";
      if (!retry) return;
      if (event.code === 4003) {
        pairingCode = "";
        connText.textContent = "配对失败，刷新重试";
        return;
      }
      connText.textContent = event.code === 4009 ? "手柄已被其他页面占用" : "重连中...";
      setTimeout(connect, event.code === 4009 ? 2000 : 1000);
    };

    ws.onerror = () => {
      try { ws.close(); } catch (_) {}
    };
  }

  setInterval(() => {
    if (connected && ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: "ping", t: performance.now() }));
    }
  }, 1500);

  // ---------- 普通按键绑定 ----------
  // 重发完整输入状态，便于服务端在连接异常时及时归零。
  setInterval(() => {
    if (connected && !document.hidden && !ws.bufferedAmount) flushFrame();
  }, 350);

  function bindButton(el) {
    const btnName = el.dataset.btn;
    const activeIds = new Set();

    el.addEventListener("pointerdown", (e) => {
      if (!acceptsInput()) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const wasEmpty = activeIds.size === 0;
      activeIds.add(e.pointerId);
      if (wasEmpty) {
        el.classList.add("pressed");
        vibrate(10);
        pressRef(btnName, +1);
        markDirty(true);
      }
    });

    const releaseAll = () => {
      if (!activeIds.size) return;
      activeIds.clear();
      el.classList.remove("pressed");
      pressRef(btnName, -1);
      markDirty(true);
    };
    const release = (e) => {
      if (!activeIds.has(e.pointerId)) return;
      if (activeIds.size === 1) releaseAll();
      else activeIds.delete(e.pointerId);
    };

    el.addEventListener("pointerup", release);
    el.addEventListener("pointercancel", release);
    el.addEventListener("lostpointercapture", release);
    inputReleases.add(releaseAll);
  }

  document.querySelectorAll("[data-btn]").forEach(bindButton);

  // ---------- LT / RT 扳机（支持普通按键 & 滑动压感条双模式） ----------
  function bindTrigger(el) {
    const trig = el.dataset.trigger; // "lt" | "rt"
    const fill = el.querySelector(".trigger-fill");
    const pct = el.querySelector(".trigger-pct");
    let activeId = null;

    const setVal = (v) => {
      const val = clamp(v, 0, 1);
      triggerSources[trig].direct = val;
      fill.style.height = `${Math.round(val * 100)}%`;
      pct.textContent = `${Math.round(val * 100)}%`;
      el.classList.toggle("pressed", val > 0.02);
      markDirty(false);
    };

    const computeAnalog = (clientY) => {
      const rect = el.getBoundingClientRect();
      // 顶部 = 0%，底部 = 100%（手指按住往下拉平滑加大油门/蓄力）
      return clamp((clientY - rect.top) / rect.height, 0, 1);
    };

    el.addEventListener("pointerdown", (e) => {
      if (!acceptsInput() || activeId !== null) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      activeId = e.pointerId;
      vibrate(12);
      if (isAnalogTriggers()) {
        setVal(computeAnalog(e.clientY));
      } else {
        setVal(1.0);
        flushFrame();
      }
    });

    el.addEventListener("pointermove", (e) => {
      if (e.pointerId !== activeId || !isAnalogTriggers()) return;
      setVal(computeAnalog(e.clientY));
    });

    const release = () => {
      if (activeId === null) return;
      activeId = null;
      setVal(0);
      markDirty(true);
    };
    const onEnd = (e) => {
      if (e.pointerId === activeId) release();
    };
    el.addEventListener("pointerup", onEnd);
    el.addEventListener("pointercancel", onEnd);
    el.addEventListener("lostpointercapture", onEnd);
    inputReleases.add(release);
  }

  document.querySelectorAll("[data-trigger]").forEach(bindTrigger);

  // ---------- 滑动式十字键 ----------
  const dpadArea = document.getElementById("dpad-area");
  const dpadBtns = {
    UP: dpadArea.querySelector('[data-dpad="UP"]'),
    DOWN: dpadArea.querySelector('[data-dpad="DOWN"]'),
    LEFT: dpadArea.querySelector('[data-dpad="LEFT"]'),
    RIGHT: dpadArea.querySelector('[data-dpad="RIGHT"]'),
  };
  const dpadState = { UP: false, DOWN: false, LEFT: false, RIGHT: false };
  let dpadPointerId = null;

  function updateDpadFromPoint(clientX, clientY) {
    const rect = dpadArea.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = (clientX - cx) / (rect.width / 2);
    const dy = (clientY - cy) / (rect.height / 2);
    const dead = 0.22;

    const next = {
      UP: dy < -dead,
      DOWN: dy > dead,
      LEFT: dx < -dead,
      RIGHT: dx > dead,
    };

    let changed = false;
    for (const dir of ["UP", "DOWN", "LEFT", "RIGHT"]) {
      if (dpadState[dir] !== next[dir]) {
        dpadState[dir] = next[dir];
        dpadBtns[dir].classList.toggle("pressed", next[dir]);
        pressRef(`DPAD_${dir}`, next[dir] ? +1 : -1);
        changed = true;
      }
    }

    const lx = (next.RIGHT ? 1 : 0) - (next.LEFT ? 1 : 0);
    const ly = (next.UP ? 1 : 0) - (next.DOWN ? 1 : 0);
    if (dpadStick.lx !== lx || dpadStick.ly !== ly) {
      dpadStick.lx = lx;
      dpadStick.ly = ly;
      changed = true;
    }
    if (changed) markDirty(true);
  }

  function clearDpad() {
    let changed = false;
    for (const dir of ["UP", "DOWN", "LEFT", "RIGHT"]) {
      if (dpadState[dir]) {
        dpadState[dir] = false;
        dpadBtns[dir].classList.remove("pressed");
        pressRef(`DPAD_${dir}`, -1);
        changed = true;
      }
    }
    if (dpadStick.lx !== 0 || dpadStick.ly !== 0) {
      dpadStick.lx = 0;
      dpadStick.ly = 0;
      changed = true;
    }
    if (changed) markDirty(true);
  }

  dpadArea.addEventListener("pointerdown", (e) => {
    if (!acceptsInput() || dpadPointerId !== null) return;
    e.preventDefault();
    dpadArea.setPointerCapture(e.pointerId);
    dpadPointerId = e.pointerId;
    vibrate(8);
    updateDpadFromPoint(e.clientX, e.clientY);
  });
  dpadArea.addEventListener("pointermove", (e) => {
    if (e.pointerId !== dpadPointerId) return;
    updateDpadFromPoint(e.clientX, e.clientY);
  });
  const releaseDpad = () => {
    dpadPointerId = null;
    clearDpad();
  };
  const endDpad = (e) => {
    if (e.pointerId === dpadPointerId) releaseDpad();
  };
  dpadArea.addEventListener("pointerup", endDpad);
  dpadArea.addEventListener("pointercancel", endDpad);
  dpadArea.addEventListener("lostpointercapture", endDpad);
  inputReleases.add(releaseDpad);

  // ---------- 虚拟摇杆（支持固定 & 浮动摇杆模式） ----------
  const leftStickEl = document.getElementById("left-stick");
  const rightStickEl = document.getElementById("right-stick");
  const leftFloatZone = document.getElementById("left-float-zone");

  function bindStick(baseEl, axisX, axisY, floatZoneEl = null) {
    const knob = baseEl.querySelector(".stick-knob");
    let activeId = null;
    let originX = 0;
    let originY = 0;
    let isFloatingNow = false;

    const updateFromDelta = (dx, dy) => {
      const rect = baseEl.getBoundingClientRect();
      const maxR = rect.width * 0.36;
      const dist = Math.hypot(dx, dy);
      if (dist > maxR) {
        dx = (dx / dist) * maxR;
        dy = (dy / dist) * maxR;
      }
      knob.style.transform = `translate(${dx}px, ${dy}px)`;

      let nx = Number((dx / maxR).toFixed(3));
      let ny = Number((-dy / maxR).toFixed(3));
      if (Math.abs(nx) < 0.08) nx = 0;
      if (Math.abs(ny) < 0.08) ny = 0;

      if (stickInput[axisX] !== nx || stickInput[axisY] !== ny) {
        stickInput[axisX] = nx;
        stickInput[axisY] = ny;
        markDirty(false);
      }
    };

    const startStick = (e, floatStart) => {
      if (!acceptsInput() || activeId !== null) return;
      e.preventDefault();
      (floatStart ? floatZoneEl : baseEl).setPointerCapture(e.pointerId);
      activeId = e.pointerId;
      isFloatingNow = floatStart;
      baseEl.classList.add("active");

      if (floatStart) {
        const canvasRect = padCanvas.getBoundingClientRect();
        const px = ((e.clientX - canvasRect.left) / canvasRect.width) * 100;
        const py = ((e.clientY - canvasRect.top) / canvasRect.height) * 100;
        baseEl.style.setProperty("--x", `${clamp(px, 8, 44)}%`);
        baseEl.style.setProperty("--y", `${clamp(py, 22, 85)}%`);
        originX = e.clientX;
        originY = e.clientY;
        updateFromDelta(0, 0);
      } else {
        const rect = baseEl.getBoundingClientRect();
        originX = rect.left + rect.width / 2;
        originY = rect.top + rect.height / 2;
        updateFromDelta(e.clientX - originX, e.clientY - originY);
      }
    };

    const moveStick = (e) => {
      if (e.pointerId !== activeId) return;
      updateFromDelta(e.clientX - originX, e.clientY - originY);
    };

    const releaseStick = () => {
      if (activeId === null) return;
      activeId = null;
      knob.style.transform = "translate(0px, 0px)";
      baseEl.classList.remove("active");
      if (isFloatingNow) {
        isFloatingNow = false;
        applyWidgetStyle(baseEl, getCurrentLayout()[baseEl.dataset.widget]);
      }
      if (stickInput[axisX] !== 0 || stickInput[axisY] !== 0) {
        stickInput[axisX] = 0;
        stickInput[axisY] = 0;
        markDirty(true);
      }
    };

    const endStick = (e) => {
      if (e.pointerId === activeId) releaseStick();
    };
    inputReleases.add(releaseStick);
    baseEl.addEventListener("pointerdown", (e) => startStick(e, false));
    baseEl.addEventListener("pointermove", moveStick);
    baseEl.addEventListener("pointerup", endStick);
    baseEl.addEventListener("pointercancel", endStick);
    baseEl.addEventListener("lostpointercapture", endStick);

    if (floatZoneEl) {
      floatZoneEl.addEventListener("pointerdown", (e) => {
        if (!config.floatingStick || config.leftMode !== "stick") return;
        startStick(e, true);
      });
      floatZoneEl.addEventListener("pointermove", moveStick);
      floatZoneEl.addEventListener("pointerup", endStick);
      floatZoneEl.addEventListener("pointercancel", endStick);
      floatZoneEl.addEventListener("lostpointercapture", endStick);
    }
  }

  bindStick(leftStickEl, "lx", "ly", leftFloatZone);
  bindStick(rightStickEl, "rx", "ry");

  // ---------- 布局管理 & 可视化拖拽编辑器 ----------
  const presetSelect = document.getElementById("preset-select");
  const editBar = document.getElementById("edit-bar");
  const editTargetName = document.getElementById("edit-target-name");
  const editScale = document.getElementById("edit-scale");
  const editOpacity = document.getElementById("edit-opacity");
  let selectedWidgetEl = null;

  function getCurrentLayout() {
    return config.layouts[config.preset];
  }

  function applyWidgetStyle(el, item) {
    if (!item) return;
    el.style.setProperty("--x", `${item.x}%`);
    el.style.setProperty("--y", `${item.y}%`);
    el.style.setProperty("--scale", String(item.scale ?? 1));
    el.style.setProperty("--opacity", String(item.opacity ?? 1));
    if (el.dataset.widget !== "leftStick" && el.dataset.widget !== "dpad") {
      el.classList.toggle("hidden", Boolean(item.hidden));
    }
  }

  function applyAllLayouts() {
    const layout = getCurrentLayout();
    document.querySelectorAll(".hud-widget").forEach((el) => {
      const id = el.dataset.widget;
      if (layout[id]) applyWidgetStyle(el, layout[id]);
    });
    // 左控模式
    leftStickEl.classList.toggle("hidden", config.leftMode !== "stick");
    dpadArea.classList.toggle("hidden", config.leftMode !== "dpad");
    leftFloatZone.classList.toggle("hidden", !config.floatingStick || config.leftMode !== "stick" || editingLayout);
    document.getElementById("btn-left-type").textContent = config.leftMode === "stick" ? "左: 摇杆" : "左: 十字键";
    const analog = isAnalogTriggers();
    document.body.classList.toggle("analog-triggers", analog);
    const optAnalogEl = document.getElementById("opt-analog-trigger");
    if (optAnalogEl) optAnalogEl.checked = analog;
  }

  function selectWidgetForEdit(el) {
    if (selectedWidgetEl) selectedWidgetEl.classList.remove("selected");
    selectedWidgetEl = el;
    if (!el) {
      editTargetName.textContent = "点击任意控件选中并拖动";
      return;
    }
    el.classList.add("selected");
    editTargetName.textContent = `正在编辑: ${el.dataset.label || el.dataset.widget}`;
    const item = getCurrentLayout()[el.dataset.widget];
    if (item) {
      editScale.value = String(item.scale ?? 1);
      editOpacity.value = String(item.opacity ?? 1);
    }
  }

  function makeDraggable(el) {
    let dragId = null;
    el.addEventListener("pointerdown", (e) => {
      if (!editingLayout) return;
      e.preventDefault();
      e.stopPropagation();
      el.setPointerCapture(e.pointerId);
      dragId = e.pointerId;
      selectWidgetForEdit(el);
    });
    el.addEventListener("pointermove", (e) => {
      if (!editingLayout || e.pointerId !== dragId) return;
      const rect = padCanvas.getBoundingClientRect();
      const x = clamp(((e.clientX - rect.left) / rect.width) * 100, 4, 96);
      const y = clamp(((e.clientY - rect.top) / rect.height) * 100, 8, 94);
      const layout = getCurrentLayout();
      const id = el.dataset.widget;
      layout[id] = { ...(layout[id] || { scale: 1, opacity: 1 }), x: Number(x.toFixed(1)), y: Number(y.toFixed(1)) };
      applyWidgetStyle(el, layout[id]);
    });
    const endDrag = (e) => {
      if (e.pointerId === dragId) dragId = null;
    };
    el.addEventListener("pointerup", endDrag);
    el.addEventListener("pointercancel", endDrag);
  }

  document.querySelectorAll(".hud-widget").forEach(makeDraggable);

  editScale.addEventListener("input", () => {
    if (!selectedWidgetEl) return;
    const item = getCurrentLayout()[selectedWidgetEl.dataset.widget];
    if (!item) return;
    item.scale = Number(editScale.value);
    applyWidgetStyle(selectedWidgetEl, item);
  });

  editOpacity.addEventListener("input", () => {
    if (!selectedWidgetEl) return;
    const item = getCurrentLayout()[selectedWidgetEl.dataset.widget];
    if (!item) return;
    item.opacity = Number(editOpacity.value);
    applyWidgetStyle(selectedWidgetEl, item);
  });

  function setEditMode(on) {
    if (on) releaseAllInput();
    editingLayout = on;
    document.body.classList.toggle("editing-layout", on);
    editBar.classList.toggle("hidden", !on);
    document.getElementById("btn-edit-layout").classList.toggle("active", on);
    if (!on) {
      selectWidgetForEdit(null);
      saveConfig();
    }
    applyAllLayouts();
  }

  document.getElementById("btn-edit-layout").addEventListener("click", () => setEditMode(!editingLayout));
  document.getElementById("btn-edit-done").addEventListener("click", () => setEditMode(false));
  document.getElementById("btn-edit-reset").addEventListener("click", () => {
    config.layouts[config.preset] = deepClone(DEFAULT_PRESETS[config.preset]);
    config.analogTriggersByPreset[config.preset] = DEFAULT_ANALOG_TRIGGERS[config.preset];
    // 保留已有宏按钮的默认坐标
    config.macros.forEach((m, i) => {
      config.layouts[config.preset][m.id] = { x: 42 + (i % 3) * 10, y: 24 + Math.floor(i / 3) * 14, scale: 1, opacity: 1 };
    });
    saveConfig();
    applyAllLayouts();
    selectWidgetForEdit(null);
  });

  // ---------- 自定义宏按键 & 连发 (Turbo) ----------
  const macroLayer = document.getElementById("macro-layer");
  const macroListEl = document.getElementById("macro-list");
  const macroReleases = new Set();

  function renderMacros() {
    for (const release of macroReleases) {
      release();
      inputReleases.delete(release);
    }
    macroReleases.clear();

    macroLayer.innerHTML = "";
    macroListEl.innerHTML = "";

    const layout = getCurrentLayout();
    config.macros.forEach((m, idx) => {
      // 确保每个预设都有坐标
      for (const p of Object.keys(config.layouts)) {
        if (!config.layouts[p][m.id]) {
          config.layouts[p][m.id] = { x: 40 + (idx % 3) * 11, y: 24 + Math.floor(idx / 3) * 14, scale: 1, opacity: 1 };
        }
      }

      // 1. 屏幕上的宏按钮
      const btn = document.createElement("div");
      btn.className = "hud-widget macro-btn";
      btn.dataset.widget = m.id;
      btn.dataset.label = `宏: ${m.name}`;
      const label = document.createElement("span");
      label.textContent = m.name;
      const keysLabel = document.createElement("small");
      keysLabel.textContent = m.turbo ? `连发 ${m.hz}Hz` : m.keys.join("+");
      btn.append(label, keysLabel);
      applyWidgetStyle(btn, layout[m.id]);
      makeDraggable(btn);

      let activeId = null;
      let keysDown = false;
      let timer = null;

      const setMacroKeys = (down) => {
        if (keysDown === down) return;
        keysDown = down;
        for (const k of m.keys) pressRef(k, down ? +1 : -1);
        markDirty(true);
      };

      btn.addEventListener("pointerdown", (e) => {
        if (!acceptsInput() || activeId !== null) return;
        e.preventDefault();
        btn.setPointerCapture(e.pointerId);
        activeId = e.pointerId;
        btn.classList.add("pressed");
        vibrate(12);
        setMacroKeys(true);

        if (m.turbo) {
          const intervalMs = Math.max(20, Math.round(500 / clamp(m.hz || 12, 4, 25)));
          timer = setInterval(() => setMacroKeys(!keysDown), intervalMs);
        }
      });

      const releaseMacro = () => {
        if (activeId === null) return;
        activeId = null;
        if (timer !== null) clearInterval(timer);
        timer = null;
        btn.classList.remove("pressed");
        setMacroKeys(false);
      };
      const stopMacro = (e) => {
        if (e.pointerId === activeId) releaseMacro();
      };

      btn.addEventListener("pointerup", stopMacro);
      btn.addEventListener("pointercancel", stopMacro);
      btn.addEventListener("lostpointercapture", stopMacro);
      macroReleases.add(releaseMacro);
      inputReleases.add(releaseMacro);
      macroLayer.appendChild(btn);

      // 2. 设置面板中的列表项
      const row = document.createElement("div");
      row.className = "macro-item";
      const details = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = m.name;
      const summary = document.createElement("span");
      summary.className = "muted";
      summary.style.marginLeft = "6px";
      summary.textContent = m.keys.join("+") + (m.turbo ? ` · 连发 ${m.hz}Hz` : "");
      details.append(name, summary);
      const remove = document.createElement("button");
      remove.className = "pill danger";
      remove.textContent = "删除";
      row.append(details, remove);
      remove.addEventListener("click", () => {
        config.macros = config.macros.filter((x) => x.id !== m.id);
        for (const p of Object.keys(config.layouts)) delete config.layouts[p][m.id];
        saveConfig();
        renderMacros();
      });
      macroListEl.appendChild(row);
    });
  }

  document.getElementById("btn-add-macro").addEventListener("click", () => {
    const nameInput = document.getElementById("macro-name");
    const keys = [...document.querySelectorAll("#macro-key-picker input:checked")].map((i) => i.value);
    if (keys.length === 0) {
      alert("请至少勾选 1 个绑定按键");
      return;
    }
    const name = nameInput.value.trim() || keys.join("+");
    const turbo = document.getElementById("macro-turbo").checked;
    const hz = clamp(Number(document.getElementById("macro-hz").value) || 12, 4, 25);

    config.macros.push({
      id: `macro_${Date.now().toString(36)}`,
      name,
      keys,
      turbo,
      hz,
    });
    nameInput.value = "";
    document.querySelectorAll("#macro-key-picker input:checked").forEach((i) => (i.checked = false));
    saveConfig();
    renderMacros();
  });

  // ---------- 陀螺仪体感（默认关闭，零监听开销） ----------
  const gyroBadge = document.getElementById("gyro-badge");
  const gyroStatus = document.getElementById("gyro-status");
  let gyroListening = false;
  let gyroBaseBeta = null;
  let gyroBaseGamma = null;
  let lastRawBeta = 0;
  let lastRawGamma = 0;

  function onDeviceOrientation(e) {
    if (!acceptsInput()) return;
    if (e.beta == null || e.gamma == null) return;
    lastRawBeta = e.beta;
    lastRawGamma = e.gamma;
    if (gyroBaseBeta === null) {
      gyroBaseBeta = e.beta;
      gyroBaseGamma = e.gamma;
    }

    // 适配横屏方向（90° 左横屏 / 270° 右横屏）
    const angle = (screen.orientation && screen.orientation.angle) || window.orientation || 90;
    const sign = angle === 270 || angle === -90 ? -1 : 1;

    // 横屏时 beta 控制左右倾斜(转向/X)，gamma 控制前后俯仰(Y)
    let dx = ((e.beta - gyroBaseBeta) * sign) / 35;
    let dy = ((e.gamma - gyroBaseGamma) * sign) / 35;

    dx *= config.gyro.sensitivity * (config.gyro.invX ? -1 : 1);
    dy *= config.gyro.sensitivity * (config.gyro.invY ? -1 : 1);

    if (Math.abs(dx) < 0.05) dx = 0;
    if (Math.abs(dy) < 0.05) dy = 0;

    const nx = clamp(Number(dx.toFixed(3)), -1, 1);
    const ny = clamp(Number(dy.toFixed(3)), -1, 1);
    if (gyroStick.x !== nx || gyroStick.y !== ny) {
      gyroStick.x = nx;
      gyroStick.y = ny;
      markDirty(false);
    }
  }

  async function syncGyroListener() {
    const enabled = config.gyro.mode !== "off";
    gyroBadge.classList.toggle("hidden", !enabled);

    if (!enabled) {
      if (gyroListening) {
        window.removeEventListener("deviceorientation", onDeviceOrientation);
        gyroListening = false;
      }
      gyroStick.x = 0;
      gyroStick.y = 0;
      gyroBaseBeta = null;
      gyroBaseGamma = null;
      gyroStatus.textContent = "未开启";
      markDirty(true);
      return;
    }

    if (typeof DeviceOrientationEvent !== "undefined" && typeof DeviceOrientationEvent.requestPermission === "function") {
      try {
        const perm = await DeviceOrientationEvent.requestPermission();
        if (perm !== "granted") {
          gyroStatus.textContent = "权限被拒绝";
          return;
        }
      } catch (_) {
        gyroStatus.textContent = "需 HTTPS 才能授权陀螺仪";
        return;
      }
    }

    if (!gyroListening) {
      gyroBaseBeta = null;
      gyroBaseGamma = null;
      window.addEventListener("deviceorientation", onDeviceOrientation, { passive: true });
      gyroListening = true;
    }
    gyroStatus.textContent = config.gyro.mode === "left" ? "已映射: 左摇杆" : "已映射: 右摇杆";
  }

  document.getElementById("btn-gyro-cal").addEventListener("click", () => {
    gyroBaseBeta = lastRawBeta;
    gyroBaseGamma = lastRawGamma;
    gyroStick.x = 0;
    gyroStick.y = 0;
    gyroStatus.textContent = "已归零校准";
    markDirty(true);
  });

  // ---------- 顶栏与设置抽屉绑定 ----------
  presetSelect.value = config.preset;
  presetSelect.addEventListener("change", () => {
    releaseAllInput();
    config.preset = presetSelect.value;
    saveConfig();
    applyAllLayouts();
    renderMacros();
  });

  document.getElementById("btn-left-type").addEventListener("click", () => {
    releaseAllInput();
    config.leftMode = config.leftMode === "stick" ? "dpad" : "stick";
    saveConfig();
    applyAllLayouts();
  });

  const settingsBackdrop = document.getElementById("settings-backdrop");
  document.getElementById("btn-settings").addEventListener("click", () => {
    releaseAllInput();
    settingsBackdrop.classList.remove("hidden");
  });
  document.getElementById("btn-close-settings").addEventListener("click", () => settingsBackdrop.classList.add("hidden"));
  settingsBackdrop.addEventListener("click", (e) => {
    if (e.target === settingsBackdrop) settingsBackdrop.classList.add("hidden");
  });

  const optFloating = document.getElementById("opt-floating-stick");
  const optAnalog = document.getElementById("opt-analog-trigger");
  const optHaptic = document.getElementById("opt-haptic");
  const optGyroMode = document.getElementById("opt-gyro-mode");
  const optGyroSens = document.getElementById("opt-gyro-sens");
  const optGyroInvX = document.getElementById("opt-gyro-inv-x");
  const optGyroInvY = document.getElementById("opt-gyro-inv-y");
  const gyroSensVal = document.getElementById("gyro-sens-val");

  optFloating.checked = config.floatingStick;
  optAnalog.checked = isAnalogTriggers();
  optHaptic.checked = config.haptic;
  optGyroMode.value = config.gyro.mode;
  optGyroSens.value = String(config.gyro.sensitivity);
  gyroSensVal.textContent = `${config.gyro.sensitivity.toFixed(1)}x`;
  optGyroInvX.checked = config.gyro.invX;
  optGyroInvY.checked = config.gyro.invY;

  optFloating.addEventListener("change", () => {
    config.floatingStick = optFloating.checked;
    saveConfig();
    applyAllLayouts();
  });
  optAnalog.addEventListener("change", () => {
    config.analogTriggersByPreset[config.preset] = optAnalog.checked;
    saveConfig();
    applyAllLayouts();
  });
  optHaptic.addEventListener("change", () => {
    config.haptic = optHaptic.checked;
    saveConfig();
  });
  optGyroMode.addEventListener("change", () => {
    config.gyro.mode = optGyroMode.value;
    saveConfig();
    syncGyroListener();
  });
  optGyroSens.addEventListener("input", () => {
    config.gyro.sensitivity = Number(optGyroSens.value);
    gyroSensVal.textContent = `${config.gyro.sensitivity.toFixed(1)}x`;
    saveConfig();
  });
  optGyroInvX.addEventListener("change", () => {
    config.gyro.invX = optGyroInvX.checked;
    saveConfig();
  });
  optGyroInvY.addEventListener("change", () => {
    config.gyro.invY = optGyroInvY.checked;
    saveConfig();
  });

  // 全屏与屏幕常亮（兼容 Chrome / Edge / 国产 WebKit 浏览器）
  const btnFs = document.getElementById("btn-fs");
  const getFsEl = () => document.fullscreenElement || document.webkitFullscreenElement;
  const reqFs = (el) => (el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen)?.call(el);
  const exitFs = () => (document.exitFullscreen || document.webkitExitFullscreen || document.mozCancelFullScreen)?.call(document);

  btnFs.addEventListener("click", async () => {
    try {
      if (!getFsEl()) {
        await reqFs(document.documentElement);
        if (screen.orientation && screen.orientation.lock) {
          screen.orientation.lock("landscape").catch(() => {});
        }
        if ("wakeLock" in navigator) {
          wakeLock = await navigator.wakeLock.request("screen").catch(() => null);
        }
        btnFs.textContent = "退出";
      } else {
        await exitFs();
        btnFs.textContent = "全屏";
      }
    } catch (_) {}
  });

  // 收起/展开顶栏，最大化触控空间
  const btnHideBar = document.getElementById("btn-hide-bar");
  const btnShowBar = document.getElementById("btn-show-bar");
  btnHideBar.addEventListener("click", () => {
    document.body.classList.add("bar-hidden");
    btnShowBar.classList.remove("hidden");
  });
  btnShowBar.addEventListener("click", () => {
    document.body.classList.remove("bar-hidden");
    btnShowBar.classList.add("hidden");
  });

  // 禁用移动端浏览器长按弹出系统菜单、文本选中与拖拽中断（保留输入框正常交互）
  const isEditableTarget = (target) =>
    Boolean(target && typeof target.closest === "function" && target.closest("input, textarea, select"));

  for (const evtName of ["contextmenu", "selectstart", "dragstart"]) {
    window.addEventListener(
      evtName,
      (e) => {
        if (!isEditableTarget(e.target)) e.preventDefault();
      },
      { capture: true },
    );
  }
  padCanvas.addEventListener(
    "touchstart",
    (e) => {
      if (e.target === padCanvas) e.preventDefault();
    },
    { passive: false },
  );

  // 切后台自动复位防卡键
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) releaseAllInput();
  });
  window.addEventListener("pagehide", releaseAllInput);
  window.addEventListener("blur", releaseAllInput);

  // 初始化
  applyAllLayouts();
  renderMacros();
  syncGyroListener();
  connect();
})();
