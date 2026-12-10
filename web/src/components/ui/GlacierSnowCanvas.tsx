import { useEffect, useRef } from 'react';

interface SnowParticle {
  x: number;
  y: number;
  r: number;
  vy: number;
  vx: number;
  swayAmp: number;
  phase: number;
  rot: number;
  rotSpeed: number;
  alpha: number;
  isCrystal: boolean;
}

const PARTICLE_COUNT = 36;

function createParticle(width: number, height: number, randomY: boolean): SnowParticle {
  const isCrystal = Math.random() < 0.22;
  return {
    x: Math.random() * width,
    y: randomY ? Math.random() * height : -12,
    r: isCrystal ? 4 + Math.random() * 3.5 : 1.4 + Math.random() * 2.1,
    vy: isCrystal ? 0.20 + Math.random() * 0.26 : 0.24 + Math.random() * 0.42,
    vx: (Math.random() - 0.5) * 0.20,
    swayAmp: 0.14 + Math.random() * 0.26,
    phase: Math.random() * Math.PI * 2,
    rot: Math.random() * Math.PI * 2,
    rotSpeed: (Math.random() - 0.5) * 0.008,
    alpha: isCrystal ? 0.34 + Math.random() * 0.22 : 0.36 + Math.random() * 0.28,
    isCrystal,
  };
}

export function GlacierSnowCanvas() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (mq.matches) return;

    let isDark = document.documentElement.dataset.theme === 'dark';
    const observer = new MutationObserver(() => {
      isDark = document.documentElement.dataset.theme === 'dark';
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    let width = window.innerWidth;
    let height = window.innerHeight;
    const particles: SnowParticle[] = [];

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    for (let i = 0; i < PARTICLE_COUNT; i++) {
      particles.push(createParticle(width, height, true));
    }

    let rafId = 0;
    const drawCrystal = (p: SnowParticle) => {
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.strokeStyle = isDark
        ? `rgba(186, 230, 253, ${p.alpha})`
        : `rgba(2, 132, 199, ${p.alpha * 0.52})`;
      ctx.lineWidth = 1;
      for (let i = 0; i < 3; i++) {
        ctx.rotate(Math.PI / 3);
        ctx.beginPath();
        ctx.moveTo(-p.r, 0);
        ctx.lineTo(p.r, 0);
        ctx.stroke();
      }
      ctx.restore();
    };

    const tick = () => {
      if (!document.hidden) {
        ctx.clearRect(0, 0, width, height);
        for (let i = 0; i < particles.length; i++) {
          const p = particles[i];
          p.phase += 0.012;
          p.x += p.vx + Math.sin(p.phase) * p.swayAmp;
          p.y += p.vy;
          p.rot += p.rotSpeed;

          if (p.y > height + 14) {
            particles[i] = createParticle(width, height, false);
            continue;
          }
          if (p.x < -14) p.x = width + 14;
          if (p.x > width + 14) p.x = -14;

          if (p.isCrystal) {
            drawCrystal(p);
          } else {
            ctx.beginPath();
            ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
            ctx.fillStyle = isDark
              ? `rgba(224, 242, 254, ${p.alpha})`
              : `rgba(255, 255, 255, ${Math.min(0.88, p.alpha + 0.25)})`;
            ctx.fill();
            ctx.strokeStyle = isDark
              ? `rgba(125, 211, 252, ${p.alpha * 0.45})`
              : `rgba(14, 165, 233, ${p.alpha * 0.42})`;
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }
        }
      }
      rafId = window.requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      if (document.hidden && rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (!document.hidden && !rafId) {
        rafId = window.requestAnimationFrame(tick);
      }
    };

    window.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', onVisibilityChange);
    rafId = window.requestAnimationFrame(tick);

    return () => {
      observer.disconnect();
      window.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  return <canvas ref={canvasRef} className="fixed inset-0 w-full h-full pointer-events-none z-[1]" aria-hidden="true" />;
}
