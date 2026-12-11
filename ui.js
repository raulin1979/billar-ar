const ui = (() => {
  const btnCam = document.getElementById('btnCam');
  const ballBtns = document.querySelectorAll('.ball-btn');
  const diffBtns = document.querySelectorAll('.diff-btn');
  const btnDetect = document.getElementById('btnDetect');
  const btnReset = document.getElementById('btnReset');
  const overlay = document.getElementById('overlay');
  const visionStatusText = document.getElementById('visionStatusText');
  const ballsCountText = document.getElementById('ballsCount');

  let cameraActive = false;
  let visionActive = false;
  let visionFrameId = null;

  // ---------- Reinicio condicional ----------
  // La mesa se reinicia solo al pulsar RESETEAR o al perder el tablero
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
    camera.resetDetection();
    tableLostSince = null;
    pool.setDetectedBalls([]);
    if (ballsCountText) ballsCountText.textContent = '0 bolas';
    pool.clear();
    announce('Juego reiniciado.');
  }

  btnReset.addEventListener('click', () => {
    resetGame();
  });

  function tickTableLost() {
    const hasTable = camera.lastCorners || pool.getCue() || pool.getTarget();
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

  // ---------- Vision artificial continua (tapete + bolas + trayectorias) ----------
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
      frame = camera.processFrameNow(cameraEl);
    } catch (err) {
      console.error('Vision frame error:', err);
    }

    pool.setDetectedBalls(frame.balls || []);
    pool.setCorners(frame.corners || null);

    // Contador de bolas detectadas.
    if (ballsCountText) {
      ballsCountText.textContent = `${frame.balls && frame.balls.length} bolas`;
    }

    // Indicador visual de diagnostico en vivo: porcentaje de verde y estado del tapete.
    const greenPct = Math.round((camera.lastGreenPct || 0) * 100);
    if (visionStatusText) {
      if (frame.corners && frame.corners.length === 4) {
        visionStatusText.textContent = `Mesa encuadrada (${frame.balls && frame.balls.length} bolas)`;
      } else {
        visionStatusText.textContent = `Buscando tapete... (${greenPct}% verde)`;
      }
    }

    // Aviso de voz una sola vez al detectar el tapete.
    if (frame.announced) {
      announce('Tapete detectado');
    }

    // Si la vision detecto la blanca y un objetivo, calcula y dibuja trayectorias
    // automaticamente segun el boton seleccionado (Lisas, Rayadas o Bola 8).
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
      camera.resetDetection();
    }
  });

  // ---------- Boton Detectar Mesa (fuerza deteccion y anuncio de voz) ----------
  btnDetect.addEventListener('click', () => {
    if (!cameraActive) {
      alert('Inicia la camara primero.');
      return;
    }
    const frame = camera.processFrameNow(camera.video);
    pool.setDetectedBalls(frame.balls || []);
    pool.setCorners(frame.corners || null);
    if (ballsCountText) {
      ballsCountText.textContent = `${frame.balls && frame.balls.length} bolas`;
    }
    if (frame.announced) {
      announce('Tapete detectado');
      if (visionStatusText) visionStatusText.textContent = 'IA: tapete detectado';
    } else {
      announce(frame.corners ? 'Tapete detectado' : 'No se encontro el tapete.');
      if (visionStatusText) visionStatusText.textContent = frame.corners ? 'IA: tapete detectado' : 'IA: sin tapete';
    }
  });

  btnDetect.classList.add('btn');
  btnDetect.textContent = 'Detectar Mesa';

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

  return {};
})();
