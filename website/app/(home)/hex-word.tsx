"use client";
import { useEffect, useRef } from "react";

// The zerd wordmark. It appears the way the film appears: a grid of hex digits that scrambles and
// then settles. Earlier the digits never settled into anything readable, so the name was only ever
// a shape. Now the scramble runs for a moment and then the real word fades in over it, so the
// wordmark is always legible and the effect still reads as the film.
const CHARS = "01xX>$1011abcdef";
const BLUE = "#ffd60a";

export default function HexWord({ text = "zerd" }: { text?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const cvs = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const wrap = box.current, canvas = cvs.current;
    if (!wrap || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const rnd = () => CHARS[(Math.random() * CHARS.length) | 0];
    let cells: { x: number; y: number; ch: string; blue: boolean }[] = [];
    let cell = 10, ch = 14, W = 0, H = 0, dpr = 1, raf = 0, visible = true, t0 = 0;

    const build = () => {
      W = wrap.clientWidth; H = wrap.clientHeight;
      if (!W || !H) return;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = W * dpr; canvas.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const family = getComputedStyle(canvas).fontFamily;
      // The same letters the real wordmark uses, drawn offscreen to find which cells are inside them.
      const off = document.createElement("canvas");
      off.width = W; off.height = H;
      const o = off.getContext("2d", { willReadFrequently: true })!;
      o.font = `800 100px ${family}`;
      const m = o.measureText(text);
      const size = Math.min((100 * W * 0.96) / m.width, H * 1.05);
      o.font = `800 ${size}px ${family}`;
      o.textAlign = "center"; o.textBaseline = "alphabetic";
      o.fillStyle = "#fff";
      o.fillText(text, W / 2, H * 0.8);
      const data = o.getImageData(0, 0, W, H).data;
      cell = Math.max(5, W / 128); ch = cell * 1.6;
      cells = [];
      for (let y = ch / 2; y < H; y += ch) {
        for (let x = cell / 2; x < W; x += cell) {
          if (data[((y | 0) * W + (x | 0)) * 4 + 3] > 120) {
            cells.push({ x, y, ch: rnd(), blue: Math.random() < 0.14 });
          }
        }
      }
      t0 = performance.now();
    };

    const draw = (now: number) => {
      const t = now - t0;
      ctx.clearRect(0, 0, W, H);
      ctx.font = `700 ${ch * 0.8}px ${getComputedStyle(canvas).fontFamily}`;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      // The scramble holds for a moment, then gives way to the real word underneath.
      const settle = Math.min(1, Math.max(0, (t - 900) / 700));
      ctx.globalAlpha = 1 - settle;
      for (const c of cells) {
        if (Math.random() < 0.25) c.ch = rnd();
        ctx.fillStyle = c.blue ? BLUE : "#f4f6fb";
        ctx.fillText(c.ch, c.x, c.y);
      }
      ctx.globalAlpha = 1;
    };

    const loop = (now: number) => {
      draw(now);
      if (visible) raf = requestAnimationFrame(loop);
    };
    const start = () => { cancelAnimationFrame(raf); if (reduced) { draw(t0 + 2000); } else raf = requestAnimationFrame(loop); };

    const ro = new ResizeObserver(() => { build(); start(); });
    const io = new IntersectionObserver(([en]) => { visible = en.isIntersecting; if (visible) start(); });
    ro.observe(wrap); io.observe(wrap);
    // draw once the web font is ready, so the mask uses the real letterforms
    document.fonts?.ready.then(() => { build(); start(); });
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); };
  }, [text]);

  return (
    <div className="hexword" ref={box}>
      <canvas ref={cvs} aria-hidden="true" />
      {/* The wordmark itself is real text, so it is legible, selectable and available to search engines. */}
      <span className="hexword-text">{text}</span>
    </div>
  );
}
