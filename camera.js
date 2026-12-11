const camera = (() => {
  const video = document.getElementById('cameraVideo');
  const overlay = document.getElementById('overlay');
  let stream = null;

  // Dimensiones nativas del vídeo (espacio de cámara).
  let videoWidth = 640;
  let videoHeight = 480;

  async function start() {
    if (stream) return;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'environment', width: 1280, height: 720 }
      });
      video.srcObject = stream;
      await new Promise((resolve) => { video.onloadedmetadata = resolve; });
      videoWidth = video.videoWidth || 640;
      videoHeight = video.videoHeight || 480;
      overlay.width = overlay.clientWidth || 1280;
      overlay.height = overlay.clientHeight || 720;
      video.play();
    } catch (err) {
      console.error('No se pudo acceder a la cámara:', err);
      throw err;
    }
  }

  function stop() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
      video.srcObject = null;
    }
  }

  // Devuelve el rectángulo donde se dibuja realmente el vídeo dentro del stage
  // (objeto fit: cover), para poder mapear coordenadas pantalla <-> cámara.
  function getVideoDisplayRect() {
    const stage = document.querySelector('.stage');
    const sw = stage.clientWidth;
    const sh = stage.clientHeight;
    const ar = videoWidth / videoHeight;
    const sar = sw / sh;
    let w, h, x, y;
    if (ar > sar) {
      w = sw;
      h = sw / ar;
      x = 0;
      y = (sh - h) / 2;
    } else {
      h = sh;
      w = sh * ar;
      x = (sw - w) / 2;
      y = 0;
    }
    return { x, y, w, h };
  }

  // Coordenadas de pantalla (sobre el canvas/overlay) -> coordenadas de cámara/vídeo.
  function screenToVideo(sx, sy) {
    const r = getVideoDisplayRect();
    // Fuera del área de vídeo (bandas letterbox): devuelve fuera de rango.
    if (sx < r.x || sx > r.x + r.w || sy < r.y || sy > r.y + r.h) return null;
    const nx = (sx - r.x) / r.w;
    const ny = (sy - r.y) / r.h;
    return { x: nx * videoWidth, y: ny * videoHeight };
  }

  // Coordenadas de cámara/vídeo -> coordenadas de pantalla (overlay).
  function videoToScreen(vx, vy) {
    const r = getVideoDisplayRect();
    const nx = vx / videoWidth;
    const ny = vy / videoHeight;
    return { x: r.x + nx * r.w, y: r.y + ny * r.h };
  }

  function onResize(cb) {
    const ro = new ResizeObserver(() => cb && cb());
    ro.observe(document.querySelector('.stage'));
    ro.observe(overlay);
  }

  return { start, stop, screenToVideo, videoToScreen, onResize, video, overlay };
})();
