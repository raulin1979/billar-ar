const ui = (() => {
  const btnStart = document.getElementById('btnStart');
  const startOverlay = document.getElementById('startOverlay');
  const app = document.querySelector('.app');
  const btnSolid = document.getElementById('btnBallSolid');
  const btnStriped = document.getElementById('btnBallStriped');
  const btnReset = document.getElementById('btnReset');
  const btnCameraToggle = document.getElementById('btnCameraToggle');
  const visionStatusText = document.getElementById('visionStatusText');
  const ballsCountText = document.getElementById('ballsCount');
  const overlay = document.getElementById('overlay');

  let cameraActive = false;
  let visionActive = false;
  let visionFrameId = null;

  // Tipo de bola objetivo: 'solid' (Lisas) o 'striped' (Rayadas).
  // La bola 8 es siempre el objetivo final sea cual sea la selección.
  let ballType = 'solid';

  function announce(text) {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'es-ES';
      u.rate = 1;
      window.speechSynthesis.speak(u);
    }
  }

  function setActive(btn, active) {
    btn.classList.toggle('active', active);
  }

  function selectBallType(type) {
    ballType = type;
    setActive(btnSolid, type === 'solid');
    setActive(btnStriped, type === 'striped');
    pool.setBallType(type);
  }

  function resetGame() {
    pool.setCue(null);
    pool.setTarget(null);
    pool.setCorners(null);
    pool.setDetectedBalls([]);
    camera.resetDetection();
    if (ballsCountText) ballsCountText.textContent = '0 bolas';
    pool.clear();
    announce('Juego reiniciado.');
  }

  // ---------- Cámara: arranca con un toque (el navegador exige interacción) ----------
  async function startCamera() {
    if (cameraActive) return;
    try {
      await camera.start();
      cameraActive = true;
      startOverlay.style.display = 'none';
      app.style.display = 'flex';
      await startVision();
      setCameraIcon(true);
    } catch (err) {
      alert('No se pudo iniciar la cámara: ' + err.message);
    }
  }

  btnStart.addEventListener('click', startCamera);

  // ---------- Vision continua ----------
  async function startVision() {
    if (visionActive || !cameraActive) return;
    visionActive = true;
    if (visionStatusText) visionStatusText.textContent = 'IA: detectando...';
    visionLoop();
  }

  function stopVision() {
    visionActive = false;
    if (visionFrameId) { cancelAnimationFrame(visionFrameId); visionFrameId = null; }
    if (visionStatusText) visionStatusText.textContent = 'IA: detenida';
    if (ballsCountText) ballsCountText.textContent = '0 bolas';
  }

  async function visionLoop() {
    if (!visionActive) return;
    const cameraEl = camera.video;
    let frame = { corners: null, balls: [], announced: false };
    try {
      frame = await camera.processFrameNow(cameraEl);
    } catch (err) {
      console.error('Vision frame error:', err);
      if (visionStatusText) visionStatusText.textContent = 'Error CV: ' + err.message;
    }

    pool.setDetectedBalls(frame.balls || []);
    pool.setCorners(frame.corners || null);

    if (ballsCountText) {
      ballsCountText.textContent = `${frame.balls && frame.balls.length} bolas`;
    }

    const greenPct = Math.round((camera.lastGreenPct || 0) * 100);
    if (visionStatusText) {
      if (frame.corners && frame.corners.length === 4) {
        visionStatusText.textContent = `Mesa encuadrada (${frame.balls && frame.balls.length} bolas)`;
      } else {
        visionStatusText.textContent = `Buscando tapete... (${greenPct}% verde)`;
      }
    }

    // Anuncio de voz una sola vez al detectar el tapete.
    if (frame.announced) announce('Tapete detectado');

    // Elige la bola blanca y la bola objetivo según el tipo seleccionado.
    // La bola 8 es siempre el objetivo final.
    const balls = frame.balls || [];
    const cueBall = balls.find((b) => b.tipo === 'cue');
    const eightBall = balls.find((b) => b.tipo === 'eight');
    const groupBalls = balls.filter((b) => (ballType === 'striped' ? b.tipo === 'striped' : b.tipo === 'solid'));

    // Bola objetivo: la más cercana a la blanca del grupo activo; si no queda ninguna del grupo, la 8.
    let targetBall = null;
    if (cueBall && groupBalls.length > 0) {
      groupBalls.sort((a, b) => Math.hypot(a.x - cueBall.x, a.y - cueBall.y) - Math.hypot(b.x - cueBall.x, b.y - cueBall.y));
      targetBall = groupBalls[0];
    }
    if (!targetBall && eightBall) targetBall = eightBall;

    // Actualiza posiciones continuamente (no solo la primera vez).
    pool.setCue(cueBall ? { x: cueBall.x, y: cueBall.y } : null);
    pool.setTarget(targetBall ? { x: targetBall.x, y: targetBall.y } : null);
    pool.drawFrame(camera);

    visionFrameId = requestAnimationFrame(visionLoop);
  }

  btnReset.addEventListener('click', () => {
    resetGame();
  });

  btnSolid.addEventListener('click', () => selectBallType('solid'));
  btnStriped.addEventListener('click', () => selectBallType('striped'));

  // ---------- Botón toggle de cámara (icono Play/Stop) ----------
  const ICON_PLAY = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><polygon points="5,3 19,12 5,21" /></svg>';
  const ICON_STOP = '<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><rect x="6" y="6" width="12" height="12" /></svg>';

  function setCameraIcon(isActive) {
    if (!btnCameraToggle) return;
    btnCameraToggle.classList.toggle('is-active', isActive);
    btnCameraToggle.innerHTML = isActive ? ICON_STOP : ICON_PLAY;
  }

  async function toggleCamera() {
    if (cameraActive) {
      stopVision();
      camera.stop();
      pool.stopRender();
      pool.clear();
      cameraActive = false;
      setCameraIcon(false);
    } else {
      await startCamera();
      setCameraIcon(true);
    }
  }

  btnCameraToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleCamera();
  });

  return {};
})();
