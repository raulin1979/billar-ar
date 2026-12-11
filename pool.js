const pool = (() => {
  const canvas = document.getElementById('overlay');
  const ctx = canvas.getContext('2d');

  // Tipos de bola
  const BALL = { SOLID: 'solid', STRIPED: 'striped', EIGHT: 'eight' };
  // Dificultad -> color y número máximo de rebotes en banda
  const DIFF = {
    easy:   { color: '#2ecc71', maxBounces: 0, label: 'Verde' },
    medium: { color: '#e67e22', maxBounces: 1, label: 'Naranja' },
    hard:   { color: '#e74c3c', maxBounces: 3, label: 'Rojo' }
  };

  let ballType = BALL.SOLID;
  let difficulty = 'easy';

  // Calibración: 4 esquinas de la mesa en coordenadas de pantalla (orden: TL, TR, BR, BL).
  // null si no hay calibración activa.
  let calibCorners = null;
  let calibrating = false;

  // Posiciones en espacio de cámara (mesa).
  let cue = null;      // bola blanca
  let target = null;   // objetivo (bola a embocar / punto de impacto)

  // ---------- Dibujo ----------
  function clear() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function drawCircle(p, r, color, filled = true) {
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    if (filled) ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  function drawDashedLine(points, color, dash = [10, 8]) {
    if (points.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      // Segmento con guiones discontinuos
      const x0 = points[i - 1].x, y0 = points[i - 1].y;
      const x1 = points[i].x, y1 = points[i].y;
      const dx = x1 - x0, dy = y1 - y0;
      const dist = Math.hypot(dx, dy);
      const stepX = (dash[0] + dash[1]) / dist;
      let t = 0;
      ctx.moveTo(x0, y0);
      while (t < 1) {
        const tEnd = Math.min(t + dash[0] / dist, 1);
        ctx.lineTo(x0 + dx * tEnd, y0 + dy * tEnd);
        t = tEnd + dash[1] / dist;
        if (t < 1) ctx.moveTo(x0 + dx * t, y0 + dy * t);
      }
    }
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  // ---------- Calibración / reproyección ----------
  // Mapeo bilinear cuadrado unidad <-> quad definido por 4 esquinas (pantalla).
  // Usado para llevar un toque en pantalla al espacio de cámara de la mesa.
  function bilinearInverse(px, py, corners) {
    // corners: [c00, c10, c01, c11] en orden TL, TR, BR, BL
    const c00 = corners[0], c10 = corners[1], c01 = corners[2], c11 = corners[3];
    // Resuelve bilinear inversa por Newton-Raphson.
    let u = 0.5, v = 0.5;
    for (let it = 0; it < 10; it++) {
      const a = (1 - u) * (1 - v);
      const b = u * (1 - v);
      const c = (1 - u) * v;
      const d = u * v;
      const fx = a * c00.x + b * c10.x + c * c01.x + d * c11.x - px;
      const fy = a * c00.y + b * c10.y + c * c01.y + d * c11.y - py;
      // Jacobiana
      const dux = -(1 - v) * c00.x + (1 - v) * c10.x - v * c01.x + v * c11.x;
      const duy = -(1 - v) * c00.y + (1 - v) * c10.y - v * c01.y + v * c11.y;
      const dvx = -(1 - u) * c00.x - u * c10.x + (1 - u) * c01.x + u * c11.x;
      const dvy = -(1 - u) * c00.y - u * c10.y + (1 - u) * c01.y + u * c11.y;
      const det = dux * dvy - duy * dvx;
      if (Math.abs(det) < 1e-9) break;
      const nu = u - (fx * dvy - fy * dvx) / det;
      const nv = v - (dux * fy - duy * fx) / det;
      if (Math.abs(nu - u) < 1e-6 && Math.abs(nv - v) < 1e-6) { u = nu; v = nv; break; }
      u = nu; v = nv;
    }
    return { u: Math.max(0, Math.min(1, u)), v: Math.max(0, Math.min(1, v)) };
  }

  function screenToTable(sx, sy) {
    if (!calibCorners) return null;
    const uv = bilinearInverse(sx, sy, calibCorners);
    // Mesa en cámara: asumimos que las 4 esquinas de calibración ya fueron
    // colocadas por el usuario sobre el vídeo; mapeamos (u,v) al rectángulo
    // de vídeo usando las mismas esquinas interpretadas en coordenadas de cámara.
    // Para simplificar, si no hay esquinas de cámara, devolvemos la posición
    // proyectada directamente en el vídeo mediante bilinear sobre las esquinas
    // de pantalla convertidas a cámara.
    return uv;
  }

  // Calcula la trayectoria desde cue hacia target con hasta maxBounces en banda.
  // Todo en coordenadas de pantalla (overlay).
  function computeTrajectory(cueP, targetP, tableRect, maxBounces) {
    if (!cueP || !targetP || !tableRect) return [];
    const points = [cueP];
    let px = cueP.x, py = cueP.y;
    let dx = targetP.x - px, dy = targetP.y - py;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) return points;
    dx /= len; dy /= len;

    const { left, top, right, bottom } = tableRect;
    let bounces = 0;
    let traveled = 0;
    const maxDist = 2000;

    while (traveled < maxDist && bounces <= maxBounces) {
      // Intersección con cada banda
      let tHit = Infinity;
      let hitSide = null;
      if (dx > 1e-6) { const t = (right - px) / dx; if (t > 0 && t < tHit) { tHit = t; hitSide = 'right'; } }
      else if (dx < -1e-6) { const t = (left - px) / dx; if (t > 0 && t < tHit) { tHit = t; hitSide = 'left'; } }
      if (dy > 1e-6) { const t = (bottom - py) / dy; if (t > 0 && t < tHit) { tHit = t; hitSide = 'bottom'; } }
      else if (dy < -1e-6) { const t = (top - py) / dy; if (t > 0 && t < tHit) { tHit = t; hitSide = 'top'; } }

      if (tHit === Infinity || tHit < 0) {
        // No choca con banda dentro del alcance: termina en la dirección actual
        const end = { x: px + dx * (maxDist - traveled), y: py + dy * (maxDist - traveled) };
        points.push(end);
        break;
      }

      const hitX = px + dx * tHit;
      const hitY = py + dy * tHit;
      // Clampa al borde (evita salidas por error numérico)
      const clamped = {
        x: Math.max(left, Math.min(right, hitX)),
        y: Math.max(top, Math.min(bottom, hitY))
      };
      points.push(clamped);
      traveled += Math.hypot(clamped.x - px, clamped.y - py);
      px = clamped.x; py = clamped.y;

      if (hitSide === 'left' || hitSide === 'right') dx = -dx;
      if (hitSide === 'top' || hitSide === 'bottom') dy = -dy;
      bounces++;
      if (bounces > maxBounces) break;
    }
    return points;
  }

  // Rectángulo de la mesa calibrado en pantalla, o fallback = área de vídeo.
  function getTableRect(camera) {
    if (calibCorners && calibCorners.length === 4) {
      const xs = calibCorners.map(c => c.x);
      const ys = calibCorners.map(c => c.y);
      return {
        left: Math.min(...xs), top: Math.min(...ys),
        right: Math.max(...xs), bottom: Math.max(...ys)
      };
    }
    const r = camera.video.getBoundingClientRect();
    const or = canvas.getBoundingClientRect();
    return { left: r.left - or.left, top: r.top - or.top, right: r.right - or.left, bottom: r.bottom - or.top };
  }

  function drawTrajectory(camera) {
    if (!cue || !target) return;
    const tableRect = getTableRect(camera);
    const diff = DIFF[difficulty];
    const points = computeTrajectory(cue, target, tableRect, diff.maxBounces);
    drawDashedLine(points, diff.color);
    drawCircle(cue, 10, '#fff', true);
    drawCircle(target, 10, '#000', true);
    drawCircle(target, 7, diff.color, true);
  }

  function drawCalibration(camera) {
    if (!calibrating) return;
    const diff = DIFF[difficulty];
    calibCorners.forEach((c) => {
      drawCircle(c, 6, diff.color, true);
    });
    // Dibuja el perímetro de la mesa calibrada
    if (calibCorners.length === 4) {
      const pts = [calibCorners[0], calibCorners[1], calibCorners[2], calibCorners[3], calibCorners[0]];
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.strokeStyle = diff.color;
      ctx.lineWidth = 3;
      ctx.setLineDash([8, 6]);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  function render(camera) {
    clear();
    drawTrajectory(camera);
    drawCalibration(camera);
    requestAnimationFrame(() => render(camera));
  }

  return {
    BALL, DIFF,
    setBallType(t) { ballType = t; },
    setDifficulty(d) { difficulty = d; },
    setCalibrating(v) { calibrating = v; },
    setCorners(c) { calibCorners = c; },
    setCue(p) { cue = p; },
    setTarget(p) { target = p; },
    getCue() { return cue; },
    getTarget() { return target; },
    render,
    getTableRect,
    clear
  };
})();
