import { formatTime } from './audio-utils.js';

/**
 * High-DPI scrolling live waveform visualizer used while recording.
 */
export class LiveRecorderVisualizer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.samples = [];
    this.state = 'idle'; // 'idle' | 'recording' | 'paused'
    this.width = 0;
    this.height = 0;
    this.dpr = window.devicePixelRatio || 1;

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    this.resize();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.draw();
  }

  setState(state) {
    this.state = state;
    if (state === 'idle') {
      this.samples = [];
    }
    this.draw();
  }

  pushAmplitude(level) {
    const clamped = Math.max(0.03, Math.min(1, level));
    this.samples.push(clamped);
    const maxBars = Math.max(60, Math.floor(this.width / 5));
    if (this.samples.length > maxBars) {
      this.samples.shift();
    }
    this.draw();
  }

  draw() {
    const { ctx, width, height, dpr } = this;
    if (!width || !height) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const midY = height / 2;

    // Subtle studio grid lines
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.045)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.moveTo(0, height * 0.25);
    ctx.lineTo(width, height * 0.25);
    ctx.moveTo(0, height * 0.75);
    ctx.lineTo(width, height * 0.75);
    ctx.stroke();

    if (this.state === 'idle' || this.samples.length === 0) {
      // Idle calibrated dots across center
      const spacing = 8;
      const count = Math.floor(width / spacing);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.22)';
      for (let i = 0; i < count; i++) {
        const x = i * spacing + 2;
        ctx.fillRect(x, midY - 1.5, 3, 3);
      }
      ctx.restore();
      return;
    }

    const barWidth = 3;
    const gap = 2.5;
    const step = barWidth + gap;
    const maxVisible = Math.floor((width - 20) / step);
    const visible = this.samples.slice(-maxVisible);
    const rightEdge = Math.min(width - 14, visible.length * step + 10);
    const startX = rightEdge - visible.length * step;

    const grad = ctx.createLinearGradient(0, 0, 0, height);
    if (this.state === 'recording') {
      grad.addColorStop(0, '#ff7849');
      grad.addColorStop(0.5, '#ef4444');
      grad.addColorStop(1, '#ff7849');
    } else {
      grad.addColorStop(0, '#94a3b8');
      grad.addColorStop(0.5, '#cbd5e1');
      grad.addColorStop(1, '#94a3b8');
    }

    ctx.fillStyle = grad;
    const maxBarHeight = height * 0.82;

    for (let i = 0; i < visible.length; i++) {
      const amp = visible[i];
      const barH = Math.max(4, amp * maxBarHeight);
      const x = startX + i * step;
      const y = midY - barH / 2;
      drawRoundedRect(ctx, x, y, barWidth, barH, barWidth / 2);
      ctx.fill();
    }

    // Live recording head indicator
    const headX = rightEdge + 3;
    ctx.strokeStyle = this.state === 'recording' ? '#f87171' : '#94a3b8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(headX, 10);
    ctx.lineTo(headX, height - 10);
    ctx.stroke();

    ctx.restore();
  }

  destroy() {
    this.resizeObserver.disconnect();
  }
}

/**
 * Interactive high-DPI Waveform Progress Bar with smooth sub-pixel clip progress,
 * hover time tooltip, pointer scrubbing, and full keyboard accessibility.
 */
export class WaveformProgressBar {
  constructor(container, canvas, tooltipEl, { onSeek, onTogglePlay } = {}) {
    this.container = container;
    this.canvas = canvas;
    this.tooltipEl = tooltipEl;
    this.ctx = canvas.getContext('2d');
    this.onSeek = onSeek || (() => {});
    this.onTogglePlay = onTogglePlay || (() => {});

    this.peaks = [];
    this.duration = 0;
    this.currentTime = 0;
    this.progress = 0; // 0..1
    this.hoverProgress = null; // 0..1 or null
    this.isDragging = false;
    this.isEnabled = false;

    this.width = 0;
    this.height = 0;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(this.canvas);
    this.resize();
  }

  bindEvents() {
    const getRatioFromEvent = (e) => {
      const rect = this.canvas.getBoundingClientRect();
      if (!rect.width) return 0;
      const x = e.clientX - rect.left;
      return Math.max(0, Math.min(1, x / rect.width));
    };

    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.isEnabled || e.button !== 0) return;
      this.isDragging = true;
      this.canvas.setPointerCapture(e.pointerId);
      const ratio = getRatioFromEvent(e);
      this.hoverProgress = ratio;
      this.updateHoverTooltip(ratio);
      this.setProgress(ratio, true);
      this.onSeek(ratio * this.duration, true);
    });

    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.isEnabled) return;
      const ratio = getRatioFromEvent(e);
      this.hoverProgress = ratio;
      this.updateHoverTooltip(ratio);

      if (this.isDragging) {
        this.setProgress(ratio, true);
        this.onSeek(ratio * this.duration, true);
      } else {
        this.draw();
      }
    });

    const finishDrag = (e) => {
      if (!this.isDragging) return;
      this.isDragging = false;
      try {
        this.canvas.releasePointerCapture(e.pointerId);
      } catch {
        // Ignore if not captured
      }
      const ratio = getRatioFromEvent(e);
      this.setProgress(ratio, false);
      this.onSeek(ratio * this.duration, false);
    };

    this.canvas.addEventListener('pointerup', finishDrag);
    this.canvas.addEventListener('pointercancel', finishDrag);

    this.canvas.addEventListener('pointerleave', () => {
      if (!this.isDragging) {
        this.hoverProgress = null;
        this.hideTooltip();
        this.draw();
      }
    });

    this.container.addEventListener('keydown', (e) => {
      if (!this.isEnabled || !this.duration) return;

      const step = e.shiftKey ? 1 : Math.min(5, Math.max(1, this.duration * 0.05));
      let nextTime = null;

      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
        nextTime = Math.min(this.duration, this.currentTime + step);
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
        nextTime = Math.max(0, this.currentTime - step);
      } else if (e.key === 'Home') {
        nextTime = 0;
      } else if (e.key === 'End') {
        nextTime = this.duration;
      } else if (e.key === ' ' || e.key === 'Enter') {
        e.preventDefault();
        this.onTogglePlay();
        return;
      }

      if (nextTime !== null) {
        e.preventDefault();
        const ratio = this.duration > 0 ? nextTime / this.duration : 0;
        this.setProgress(ratio, false);
        this.onSeek(nextTime, false);
      }
    });
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = rect.width;
    this.height = rect.height;
    this.canvas.width = Math.round(rect.width * this.dpr);
    this.canvas.height = Math.round(rect.height * this.dpr);
    this.draw();
  }

  setTrack(peaks, duration) {
    this.peaks = Array.isArray(peaks) ? peaks : [];
    this.duration = Number.isFinite(duration) && duration > 0 ? duration : 0;
    this.currentTime = 0;
    this.progress = 0;
    this.hoverProgress = null;
    this.isEnabled = this.peaks.length > 0 && this.duration > 0;
    this.hideTooltip();
    this.syncAria();
    this.draw();
  }

  clear() {
    this.peaks = [];
    this.duration = 0;
    this.currentTime = 0;
    this.progress = 0;
    this.hoverProgress = null;
    this.isEnabled = false;
    this.hideTooltip();
    this.syncAria();
    this.draw();
  }

  setTime(currentTime) {
    if (this.isDragging) return;
    this.currentTime = Math.max(0, Math.min(this.duration || 0, currentTime || 0));
    this.progress = this.duration > 0 ? this.currentTime / this.duration : 0;
    this.syncAria();
    this.draw();
  }

  setProgress(ratio, isScrubbing = false) {
    this.progress = Math.max(0, Math.min(1, ratio));
    this.currentTime = this.progress * this.duration;
    if (!isScrubbing) {
      this.syncAria();
    }
    this.draw();
  }

  syncAria() {
    this.container.setAttribute('aria-valuemin', '0');
    this.container.setAttribute('aria-valuemax', String(Math.round(this.duration * 10) / 10));
    this.container.setAttribute('aria-valuenow', String(Math.round(this.currentTime * 10) / 10));
    this.container.setAttribute(
      'aria-valuetext',
      this.isEnabled
        ? `${formatTime(this.currentTime)} of ${formatTime(this.duration)}`
        : 'No recording loaded'
    );
    this.container.setAttribute('aria-disabled', this.isEnabled ? 'false' : 'true');
  }

  updateHoverTooltip(ratio) {
    if (!this.tooltipEl || !this.isEnabled) return;
    const hoverTime = ratio * this.duration;
    this.tooltipEl.textContent = formatTime(hoverTime, true);
    this.tooltipEl.hidden = false;

    const clampedPx = Math.max(30, Math.min(this.width - 30, ratio * this.width));
    this.tooltipEl.style.left = `${clampedPx}px`;
  }

  hideTooltip() {
    if (this.tooltipEl) {
      this.tooltipEl.hidden = true;
    }
  }

  getDisplayBars(targetCount) {
    if (!this.peaks.length || targetCount <= 0) return [];
    const bars = new Float32Array(targetCount);
    for (let i = 0; i < targetCount; i++) {
      const start = Math.floor((i / targetCount) * this.peaks.length);
      const end = Math.max(start + 1, Math.floor(((i + 1) / targetCount) * this.peaks.length));
      let peak = 0;
      for (let j = start; j < end && j < this.peaks.length; j++) {
        if (this.peaks[j] > peak) peak = this.peaks[j];
      }
      bars[i] = peak;
    }
    return bars;
  }

  draw() {
    const { ctx, width, height, dpr } = this;
    if (!width || !height) return;

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, width, height);

    const midY = height / 2;

    // Subtle center baseline
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.06)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    if (!this.peaks.length) {
      // Placeholder subtle wave silhouette when empty
      const barW = 3;
      const gap = 4;
      const step = barW + gap;
      const count = Math.floor(width / step);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.14)';
      for (let i = 0; i < count; i++) {
        const t = i / Math.max(1, count - 1);
        const h = 8 + Math.sin(t * Math.PI * 5) * 6 + Math.sin(t * Math.PI) * 10;
        drawRoundedRect(ctx, i * step + 2, midY - h / 2, barW, h, 1.5);
        ctx.fill();
      }
      ctx.restore();
      return;
    }

    const barWidth = width < 480 ? 2.5 : 3;
    const gap = width < 480 ? 2 : 2.5;
    const step = barWidth + gap;
    const barCount = Math.max(24, Math.floor(width / step));
    const bars = this.getDisplayBars(barCount);
    const totalW = barCount * step - gap;
    const offsetX = (width - totalW) / 2;
    const maxBarH = height * 0.78;
    const progressX = this.progress * width;

    const traceAllBars = () => {
      ctx.beginPath();
      for (let i = 0; i < barCount; i++) {
        const amp = bars[i];
        const barH = Math.max(4, amp * maxBarH);
        const x = offsetX + i * step;
        const y = midY - barH / 2;
        addRoundedRectToPath(ctx, x, y, barWidth, barH, barWidth / 2);
      }
    };

    // 1. Base unplayed waveform bars
    ctx.fillStyle = '#363c4a';
    traceAllBars();
    ctx.fill();

    // 2. Hover preview region (between progress and hover cursor)
    if (this.hoverProgress !== null && this.isEnabled) {
      const hoverX = this.hoverProgress * width;
      const minX = Math.min(progressX, hoverX);
      const regionW = Math.abs(hoverX - progressX);
      if (regionW > 0.5) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(minX, 0, regionW, height);
        ctx.clip();
        ctx.fillStyle = hoverX > progressX ? '#566075' : 'rgba(255, 138, 61, 0.45)';
        traceAllBars();
        ctx.fill();
        ctx.restore();
      }
    }

    // 3. Played progress portion (clipped cleanly at sub-pixel progressX)
    if (progressX > 0) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, progressX, height);
      ctx.clip();

      const playedGrad = ctx.createLinearGradient(0, 0, 0, height);
      playedGrad.addColorStop(0, '#ff8f4c');
      playedGrad.addColorStop(0.5, '#ff5a36');
      playedGrad.addColorStop(1, '#ff8f4c');

      ctx.fillStyle = playedGrad;
      traceAllBars();
      ctx.fill();
      ctx.restore();
    }

    // 4. Hover ghost vertical hairline
    if (this.hoverProgress !== null && this.isEnabled) {
      const hx = this.hoverProgress * width;
      ctx.strokeStyle = 'rgba(244, 244, 246, 0.35)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(hx, 6);
      ctx.lineTo(hx, height - 6);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // 5. Crisp Playhead Needle + Caps
    const px = Math.max(1, Math.min(width - 1, progressX));
    ctx.save();
    ctx.shadowColor = 'rgba(255, 90, 54, 0.55)';
    ctx.shadowBlur = 8;
    ctx.strokeStyle = '#fff5f0';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(px, 6);
    ctx.lineTo(px, height - 6);
    ctx.stroke();

    // Top & bottom playhead dots
    ctx.fillStyle = '#ff6b42';
    ctx.beginPath();
    ctx.arc(px, 6, 3.5, 0, Math.PI * 2);
    ctx.arc(px, height - 6, 3.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }

  destroy() {
    this.resizeObserver.disconnect();
  }
}

/**
 * Draws a compact static/progress sparkline waveform inside a library item.
 */
export function drawMiniWaveform(canvas, peaks, progress = 0, isActive = false) {
  const ctx = canvas.getContext('2d');
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const width = canvas.parentElement?.clientWidth || canvas.clientWidth || 120;
  const height = canvas.parentElement?.clientHeight || canvas.clientHeight || 28;
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.clearRect(0, 0, width, height);

  const barW = 2;
  const gap = 1.5;
  const step = barW + gap;
  const count = Math.max(12, Math.floor(width / step));
  const midY = height / 2;
  const maxH = height * 0.85;
  const src = peaks && peaks.length ? peaks : [0.2, 0.4, 0.3, 0.6, 0.4];

  for (let i = 0; i < count; i++) {
    const idx = Math.min(src.length - 1, Math.floor((i / count) * src.length));
    const amp = src[idx];
    const barH = Math.max(3, amp * maxH);
    const x = i * step;
    const ratio = i / count;

    if (isActive && ratio <= progress) {
      ctx.fillStyle = '#ff6b42';
    } else if (isActive) {
      ctx.fillStyle = '#525b6e';
    } else {
      ctx.fillStyle = '#3f4656';
    }

    drawRoundedRect(ctx, x, midY - barH / 2, barW, barH, 1);
    ctx.fill();
  }

  ctx.restore();
}

function drawRoundedRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  addRoundedRectToPath(ctx, x, y, w, h, r);
}

function addRoundedRectToPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}
