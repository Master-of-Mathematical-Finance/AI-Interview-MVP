/** Confetti burst (after Magic UI), fired when a question is marked solved. */

const COLORS = ["#2B54E0", "#F2B544", "#0E9C8A", "#8B5CF6", "#FF7A72"];
const rand = (a: number, b: number) => a + Math.random() * (b - a);

export function confetti({
  x,
  y,
  count = 90,
  spread = 70,
}: { x?: number; y?: number; count?: number; spread?: number } = {}) {
  if (typeof window === "undefined") return;
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext?.("2d");
  if (!ctx) return;
  const ox = x ?? innerWidth / 2;
  const oy = y ?? innerHeight / 2;
  canvas.className = "mu-confetti";
  const dpr = window.devicePixelRatio || 1;
  canvas.width = innerWidth * dpr;
  canvas.height = innerHeight * dpr;
  document.body.appendChild(canvas);
  ctx.scale(dpr, dpr);
  const parts = Array.from({ length: count }, () => {
    const angle = ((-90 + rand(-spread / 2, spread / 2)) * Math.PI) / 180;
    const v = rand(7, 14);
    return {
      x: ox,
      y: oy,
      vx: Math.cos(angle) * v,
      vy: Math.sin(angle) * v,
      w: rand(5, 9),
      h: rand(8, 14),
      r: rand(0, 6.28),
      vr: rand(-0.25, 0.25),
      c: COLORS[Math.floor(Math.random() * COLORS.length)],
      life: 1,
    };
  });
  let last = performance.now();
  const tick = (now: number) => {
    const dt = Math.min(2, (now - last) / 16.7);
    last = now;
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    let alive = 0;
    for (const p of parts) {
      p.vy += 0.32 * dt;
      p.vx *= 0.985;
      p.vy *= 0.985;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.r += p.vr * dt;
      p.life -= 0.008 * dt;
      if (p.life <= 0 || p.y > innerHeight + 20) continue;
      alive++;
      ctx.save();
      ctx.globalAlpha = Math.max(0, p.life);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.r);
      ctx.fillStyle = p.c;
      ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h * Math.abs(Math.cos(p.r * 1.7)));
      ctx.restore();
    }
    if (alive) requestAnimationFrame(tick);
    else canvas.remove();
  };
  requestAnimationFrame(tick);
}
