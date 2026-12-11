const pool = (() => {
  const canvas = document.getElementById('overlay');
  const ctx = canvas.getContext('2d');

  // Tipos de bola
  const BALL = { SOLID: 'solid', STRIPED: 'striped', EIGHT: 'eight' };
  // Dificultad -> color
  const DIFF = {
    easy:   { color: '#2ecc71', label: 'Verde' },
    medium: { color: '#e67e22', label: 'Naranja' },
    hard:   { color: '#e74c3c', label: 'Rojo' }
  };

  let ballType = BALL.SOLID;
  let difficulty = 'easy';

  // Calibracion: 4 esquinas de la mesa en pantalla (orden: TL, TR, BR, BL).
  // Ahora proviene de la deteccion automatica de vision (no requiere calibracion manual).
  let calibCorners = null;
  let calibrating = false;

  // Posiciones en espacio de pantalla (overlay).
  let cue = null;      // bola blanca
  let target = null;   // bola objetivo
  let detectedBalls = []; // bolas detectadas por vision artificial

  // Radio aproximado de una bola en pantalla (px).
  const BALL_R = 14;

  // ---------- Dibujo ----------
  function clear() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
  }

  function drawCircle(p, r, color, filled = true) {
    if (!p) return;
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fillStyle = color;
    if (filled) ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  const BALL_LABEL = { cue: 'Blanca', solid: 'Lisa', striped: 'Rayada', eight: '8' };
  const BALL_COLOR = { cue: '#fff', solid: '#000', striped: '#2ecc71', eight: '#e74c3c' };

  // Dibuja un círculo visible con etiqueta alrededor de cada bola detectada.
  function drawDetectedBalls() {
    detectedBalls.forEach((b) => {
      const r = Math.max(b.radio || BALL_R, BALL_R);
      const color = BALL_COLOR[b.tipo] || '#fff';
      drawCircle(b, r, color, false);
      ctx.fillStyle = color;
      ctx.font = 'bold 12px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(BALL_LABEL[b.tipo] || b.tipo, b.x, b.y - r - 8);
    });
  }

  // Dibuja una linea recta entre dos puntos, asegurando que NO se sale del
  // rectangulo de la mesa (clampa el segmento al rectangulo).
  function drawStraightSegment(p0, p1, color, width = 5, dash = [12, 10], tableRect) {
    if (!p0 || !p1) return;
    const { left, top, right, bottom } = tableRect || { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };
    // Clampa ambos extremos al rectangulo de la mesa para que la raya nunca salga fuera.
    const a = {
      x: Math.max(left, Math.min(right, p0.x)),
      y: Math.max(top, Math.min(bottom, p0.y))
    };
    const b = {
      x: Math.max(left, Math.min(right, p1.x)),
      y: Math.max(top, Math.min(bottom, p1.y))
    };
    drawDashedLine([a, b], color, dash, width);
  }

  function drawDashedLine(points, color, dash = [10, 8], width = 4) {
    if (!points || points.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(points[0].x, points[0].y);
    for (let i = 1; i < points.length; i++) {
      const x0 = points[i - 1].x, y0 = points[i - 1].y;
      const x1 = points[i].x, y1 = points[i].y;
      const dx = x1 - x0, dy = y1 - y0;
      const dist = Math.hypot(dx, dy);
      if (dist < 1e-6) continue;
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
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  // ---------- Calibracion / reprojeccion ----------
  function bilinearInverse(px, py, corners) {
    const c00 = corners[0], c10 = corners[1], c01 = corners[2], c11 = corners[3];
    let u = 0.5, v = 0.5;
    for (let it = 0; it < 10; it++) {
      const a = (1 - u) * (1 - v);
      const b = u * (1 - v);
      const c = (1 - u) * v;
      const d = u * v;
      const fx = a * c00.x + b * c10.x + c * c01.x + d * c11.x - px;
      const fy = a * c00.y + b * c10.y + c * c01.y + d * c11.y - py;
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
    return bilinearInverse(sx, sy, calibCorners);
  }

  // ---------- Troneras ----------
  // 6 troneras calculadas sobre los bordes del poligono de 4 esquinas detectado:
  // 4 esquinas + punto medio de cada lado largo (top y bottom).
  function getPockets(tablePoly) {
    if (!tablePoly || tablePoly.length !== 4) return [];
    const [tl, tr, br, bl] = tablePoly;
    const midTop = { x: (tl.x + tr.x) / 2, y: (tl.y + tr.y) / 2 };
    const midBot = { x: (bl.x + br.x) / 2, y: (bl.y + br.y) / 2 };
    return [tl, tr, br, bl, midTop, midBot];
  }

  // ---------- Geometria ----------
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
  function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y }; }
  function add(a, b) { return { x: a.x + b.x, y: a.y + b.y }; }
  function scale(v, s) { return { x: v.x * s, y: v.y * s }; }
  function norm(v) { const d = Math.hypot(v.x, v.y) || 1; return { x: v.x / d, y: v.y / d }; }

  // Punto de impacto (ghost ball): centro de la blanca en el momento de golpear
  // a la bola objetivo para enviarla hacia la tronera.
  function ghostBall(targetP, pocketP) {
    const dir = norm(sub(targetP, pocketP));
    return add(targetP, scale(dir, BALL_R * 2));
  }

  // ---------- Calculo de tiro ----------
  // Poligono de la mesa (4 esquinas) en pantalla, o fallback = area de video.
  function getTablePoly(camera) {
    if (calibCorners && calibCorners.length === 4) {
      return calibCorners;
    }
    const r = camera.video.getBoundingClientRect();
    const or = canvas.getBoundingClientRect();
    return [
      { x: r.left - or.left, y: r.top - or.top },
      { x: r.right - or.left, y: r.top - or.top },
      { x: r.right - or.left, y: r.bottom - or.top },
      { x: r.left - or.left, y: r.bottom - or.top }
    ];
  }

  // Rectangulo bounding del poligono (para clamp de lineas).
  function getTableRect(tablePoly) {
    if (!tablePoly || tablePoly.length === 0) return null;
    const xs = tablePoly.map(c => c.x);
    const ys = tablePoly.map(c => c.y);
    return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) };
  }

  // Calcular el mejor tiro para la bola objetivo dada hacia las 6 troneras.
  // Devuelve { cue, ghost, target, pocket, difficulty: 0-100 } (sin rebotes, 2 segmentos).
  function computeBestShot(camera) {
    if (!cue || !target) return null;
    const tablePoly = getTablePoly(camera);
    const tableRect = getTableRect(tablePoly);
    const pockets = getPockets(tablePoly);
    const diff = DIFF[difficulty];
    const results = [];

    for (const pocket of pockets) {
      const ghost = ghostBall(target, pocket);
      // Dificultad: angulo de corte (mas cerca de 90 = mas dificil), distancia.
      const cueToGhost = dist(cue, ghost);
      const targetToPocket = dist(target, pocket);
      const cutAngle = angleBetween(sub(ghost, target), sub(pocket, target));
      let score = 0;
      score += cutAngle / Math.PI * 40;            // 0-40 por angulo de corte
      score += Math.min(cueToGhost + targetToPocket, 1000) / 1000 * 30; // 0-30 por distancia
      score += 30; // base de dificultad
      score = Math.min(100, Math.max(0, score));

      results.push({ cue, ghost, target, pocket, score,
        cutAngle, distTotal: cueToGhost + targetToPocket });
    }

    results.sort((a, b) => a.score - b.score);
    return results.slice(0, 3);
  }

  function angleBetween(a, b) {
    const dot = a.x * b.x + a.y * b.y;
    const na = Math.hypot(a.x, a.y) || 1;
    const nb = Math.hypot(b.x, b.y) || 1;
    const c = Math.max(-1, Math.min(1, dot / (na * nb)));
    return Math.acos(c);
  }

  // ---------- Renderizado ----------
  function drawTrajectory(camera) {
    if (!cue || !target) return;
    const tablePoly = getTablePoly(camera);
    const tableRect = getTableRect(tablePoly);
    const shots = computeBestShot(camera);
    if (!shots || shots.length === 0) return;

    const best = shots[0];
    const diff = DIFF[difficulty];

    // Rama blanca -> ghost ball (segmento recto, clampado al rectangulo de la mesa)
    drawStraightSegment(cue, best.ghost, diff.color, 5, [12, 10], tableRect);
    drawCircle(best.ghost, 10, diff.color, false); // fantasma (arillo)
    drawCircle(cue, 10, '#fff', true);

    // Rama bola objetivo -> tronera (segmento recto, clampado al rectangulo de la mesa)
    drawStraightSegment(target, best.pocket, diff.color, 5, [12, 10], tableRect);
    drawCircle(target, 10, '#000', true);
    drawCircle(best.pocket, 9, diff.color, true);

    // Alternativas siguientes (mas sutiles)
    shots.slice(1, 3).forEach((s, i) => {
      const alphaColor = i === 0 ? '#a7d7a5' : '#7fb06f';
      drawStraightSegment(cue, s.ghost, alphaColor, 3, [8, 6], tableRect);
      drawStraightSegment(target, s.pocket, alphaColor, 3, [8, 6], tableRect);
      drawCircle(s.ghost, 7, alphaColor, false);
    });
  }

  // Contorno verde del tapete detectado: se dibuja solo mientras haya mesa
// encuadrada y se borra inmediatamente al perderla (calibCorners se nula cada frame).
function drawTableContour() {
    if (!calibCorners || calibCorners.length !== 4) return;
    const pts = [calibCorners[0], calibCorners[1], calibCorners[2], calibCorners[3], calibCorners[0]];
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
    ctx.strokeStyle = '#2ecc71';
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 8]);
    ctx.stroke();
    ctx.setLineDash([]);
}

function drawCalibration(camera) {
    if (!calibrating) return;
    const diff = DIFF[difficulty];
    calibCorners.forEach((c) => {
      drawCircle(c, 6, diff.color, true);
    });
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
    drawTableContour();
    drawDetectedBalls();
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
    setDetectedBalls(balls) { detectedBalls = balls; },
    getDetectedBalls() { return detectedBalls; },
    render,
    getTablePoly,
    getTableRect,
    getPockets,
    computeBestShot,
    ghostBall,
    clear
  };
})();
