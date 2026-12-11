const ui = (() => {
  const btnCam = document.getElementById('btnCam');
  const ballBtns = document.querySelectorAll('.ball-btn');
  const diffBtns = document.querySelectorAll('.diff-btn');
  const btnCalibrate = document.getElementById('btnCalibrate');
  const btnReset = document.getElementById('btnReset');
  const cornerEls = document.querySelectorAll('.corner');
  const overlay = document.getElementById('overlay');

  let cameraActive = false;
  let calibrateMode = false;
  let draggingCorner = null;

  // ---------- Reinicio condicional ----------
  // La mesa (tablero) se reinicia solo al pulsar RESETEAR o al perder el tablero
  // durante mas de 3 segundos seguidos. No se reinicia al cambiar bola/dificultad.
  let tableLostSince = null;
  const TABLE_LOSE_THRESHOLD_MS = 3000;

  function announce(text) {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'es-ES';
      u.rate = 1;
      window.speechSynthesis.speak(u);
    }
  }

  function resetGame() {
    pool.setCue(null);
    pool.setTarget(null);
    pool.setCorners(null);
    pool.setCalibrating(false);
    calibrateMode = false;
    btnCalibrate.classList.remove('active');
    cornerEls.forEach((c) => c.classList.remove('active'));
    tableLostSince = null;
    pool.setDetectedBalls([]);
    pool.clear();
    announce('Juego reiniciado. Coloca la bola blanca y el objetivo.');
  }

  btnReset.addEventListener('click', () => {
    resetGame();
  });

  function tickTableLost() {
    const hasTable = calibrateMode || pool.getCue() || pool.getTarget();
    if (hasTable) {
      tableLostSince = null;
      return;
    }
    if (tableLostSince === null) {
      tableLostSince = Date.now();
      return;
    }
    if (Date.now() - tableLostSince >= TABLE_LOSE_THRESHOLD_MS) {
      announce('Tablero perdido. Reiniciando juego.');
      resetGame();
    }
  }
  setInterval(tickTableLost, 500);

  function setActive(group, attr, value) {
    group.forEach((b) => b.classList.toggle('active', b.getAttribute(attr) === value));
  }

  // ---------- Vision artificial continua ----------
  let visionActive = false;
  let visionFrameId = null;
  const visionStatusText = document.getElementById('visionStatusText');

  async function startVision() {
    if (visionActive || !cameraActive) return;
    visionActive = true;
    const ok = await vision.ensureOpenCV();
    if (!ok) {
      if (visionStatusText) visionStatusText.textContent = 'OpenCV no disponible';
      visionActive = false;
      return;
    }
    if (visionStatusText) visionStatusText.textContent = 'IA: detectando...';
    visionLoop();
  }

  function stopVision() {
    visionActive = false;
    if (visionFrameId) { cancelAnimationFrame(visionFrameId); visionFrameId = null; }
    if (visionStatusText) visionStatusText.textContent = 'IA: detenida';
  }

  async function visionLoop() {
    if (!visionActive) return;
    const cameraEl = camera.video;
    let frame = { corners: null, balls: [] };
    try {
      frame = await vision.processFrame(cameraEl);
    } catch (err) {
      console.error('Vision frame error:', err);
    }

    pool.setDetectedBalls(frame.balls || []);

    if (visionStatusText) {
      visionStatusText.textContent = `IA: ${frame.balls && frame.balls.length} bolas`;
    }

    // Si no hay bolas manuales colocadas y la vision detecto la blanca y un objetivo,
    // calcula y dibuja trayectorias automaticamente segun el boton seleccionado.
    if (!pool.getCue() && !pool.getTarget() && frame.balls) {
      const activeBall = document.querySelector('.ball-btn.active');
      const wanted = activeBall ? activeBall.getAttribute('data-ball') : 'solid';
      const cueBall = frame.balls.find((b) => b.tipo === 'cue');
      let targetBall = null;
      if (wanted === 'eight') {
        targetBall = frame.balls.find((b) => b.tipo === 'eight');
      } else if (wanted === 'striped') {
        targetBall = frame.balls.find((b) => b.tipo === 'striped');
      } else {
        targetBall = frame.balls.find((b) => b.tipo === 'solid');
      }
      if (!targetBall) {
        targetBall = frame.balls.find((b) => b.tipo !== 'cue' && b.tipo !== 'eight');
      }
      if (cueBall && targetBall) {
        pool.setCue({ x: cueBall.x, y: cueBall.y });
        pool.setTarget({ x: targetBall.x, y: targetBall.y });
      }
    }

    // Si hay corners detectados de vision, sincroniza calibracion visual (sin modo arrastre)
    if (frame.corners && frame.corners.length === 4 && !calibrating) {
      pool.setCorners(frame.corners);
    }

    visionFrameId = requestAnimationFrame(visionLoop);
  }

  // ---------- Camara ----------
  btnCam.addEventListener('click', async () => {
    if (!cameraActive) {
      try {
        await camera.start();
        cameraActive = true;
        btnCam.textContent = 'Detener camara';
        btnCam.classList.add('active');
        pool.render(camera);
        await startVision();
      } catch (err) {
        alert('No se pudo iniciar la camara: ' + err.message);
      }
    } else {
      camera.stop();
      cameraActive = false;
      btnCam.textContent = 'Iniciar camara';
      btnCam.classList.remove('active');
      pool.clear();
      stopVision();
      pool.setDetectedBalls([]);
    }
  });

  // ---------- Tipo de bola ----------
  ballBtns.forEach((b) => {
    b.addEventListener('click', () => {
      pool.setBallType(b.getAttribute('data-ball'));
      setActive(ballBtns, 'data-ball', b.getAttribute('data-ball'));
    });
  });

  // ---------- Dificultad ----------
  diffBtns.forEach((b) => {
    b.addEventListener('click', () => {
      pool.setDifficulty(b.getAttribute('data-diff'));
      setActive(diffBtns, 'data-diff', b.getAttribute('data-diff'));
    });
  });

  // ---------- Modo calibracion ----------
  btnCalibrate.addEventListener('click', () => {
    calibrateMode = !calibrateMode;
    pool.setCalibrating(calibrateMode);
    btnCalibrate.classList.toggle('active', calibrateMode);
    cornerEls.forEach((c) => c.classList.toggle('active', calibrateMode));

    if (calibrateMode) {
      const r = camera.video.getBoundingClientRect();
      const o = overlay.getBoundingClientRect();
      const init = [
        { x: r.left - o.left, y: r.top - o.top },
        { x: r.right - o.left, y: r.top - o.top },
        { x: r.right - o.left, y: r.bottom - o.top },
        { x: r.left - o.left, y: r.bottom - o.top }
      ];
      pool.setCorners(init);
      init.forEach((p, i) => {
        cornerEls[i].style.left = (p.x - 18) + 'px';
        cornerEls[i].style.top = (p.y - 18) + 'px';
      });
    } else {
      pool.setCorners(null);
    }
  });

  // Sincroniza las posiciones del DOM en pool (fuente de verdad)
  function syncCornersFromDOM() {
    const cur = [];
    cornerEls.forEach((c) => {
      cur.push({ x: parseFloat(c.style.left) + 18, y: parseFloat(c.style.top) + 18 });
    });
    pool.setCorners(cur);
  }

  // ---------- Arrastre de esquinas ----------
  function startDrag(index) {
    if (!calibrateMode) return;
    draggingCorner = index;
    cornerEls[index].classList.add('dragging');
  }
  function endDrag() {
    if (draggingCorner === null) return;
    cornerEls[draggingCorner].classList.remove('dragging');
    syncCornersFromDOM();
    draggingCorner = null;
  }
  function moveTo(index, clientX, clientY) {
    const o = overlay.getBoundingClientRect();
    const x = clientX - o.left;
    const y = clientY - o.top;
    const c = cornerEls[index];
    c.style.left = (x - 18) + 'px';
    c.style.top = (y - 18) + 'px';
    syncCornersFromDOM();
  }

  cornerEls.forEach((c, i) => {
    c.addEventListener('mousedown', (e) => { startDrag(i); });
    c.addEventListener('touchstart', (e) => { e.preventDefault(); startDrag(i); }, { passive: false });
  });
  overlay.addEventListener('mouseup', endDrag);
  overlay.addEventListener('touchend', (e) => { e.preventDefault(); endDrag(); });
  overlay.addEventListener('touchcancel', (e) => { e.preventDefault(); endDrag(); });
  overlay.addEventListener('mousemove', (e) => { if (draggingCorner !== null) moveTo(draggingCorner, e.clientX, e.clientY); });
  overlay.addEventListener('touchmove', (e) => {
    if (draggingCorner === null) return;
    e.preventDefault();
    moveTo(draggingCorner, e.changedTouches[0].clientX, e.changedTouches[0].clientY);
  }, { passive: false });

  // ---------- Toque en la mesa: coloca blanca y objetivo ----------
  function placePoint(clientX, clientY) {
    if (calibrateMode || draggingCorner !== null) return;
    const videoPt = camera.screenToVideo(clientX, clientY);
    if (!videoPt) return;
    const screenPt = camera.videoToScreen(videoPt.x, videoPt.y);
    if (!screenPt) return;

    const cue = pool.getCue();
    const target = pool.getTarget();
    if (!cue) {
      pool.setCue(screenPt);
    } else if (!target) {
      pool.setTarget(screenPt);
    } else {
      pool.setCue(screenPt);
      pool.setTarget(null);
    }
  }

  overlay.addEventListener('mousedown', (e) => placePoint(e.clientX, e.clientY));
  overlay.addEventListener('touchstart', (e) => {
    if (calibrateMode || draggingCorner !== null) return;
    e.preventDefault();
    placePoint(e.changedTouches[0].clientX, e.changedTouches[0].clientY);
  }, { passive: false });

  return {};
})();
