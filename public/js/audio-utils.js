/**
 * Audio processing, peak extraction, WAV encoding, and formatting helpers.
 */

export function getSupportedMimeType() {
  if (typeof MediaRecorder === 'undefined') return '';
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const type of candidates) {
    if (MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

/**
 * Extracts normalized waveform bar amplitudes from an AudioBuffer.
 * Uses a blend of peak and RMS per bucket for crisp speech dynamics.
 */
export function extractPeaks(audioBuffer, barCount = 160) {
  const channelCount = audioBuffer.numberOfChannels;
  const totalSamples = audioBuffer.length;
  if (totalSamples === 0) {
    return new Array(barCount).fill(0.08);
  }

  const samplesPerBar = Math.max(1, Math.floor(totalSamples / barCount));
  const rawValues = new Float32Array(barCount);
  let maxVal = 0.0001;

  // Mix channels or read first channel
  const channels = [];
  for (let c = 0; c < channelCount; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }

  for (let i = 0; i < barCount; i++) {
    const start = i * samplesPerBar;
    const end = Math.min(totalSamples, start + samplesPerBar);
    const step = Math.max(1, Math.floor((end - start) / 256));

    let sumSq = 0;
    let peak = 0;
    let count = 0;

    for (let s = start; s < end; s += step) {
      let sample = 0;
      for (let c = 0; c < channelCount; c++) {
        sample += channels[c][s];
      }
      sample /= channelCount;

      const abs = Math.abs(sample);
      if (abs > peak) peak = abs;
      sumSq += sample * sample;
      count++;
    }

    const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
    // Blend RMS and peak so speech envelopes look natural and expressive
    const blended = peak * 0.55 + rms * 0.9;
    rawValues[i] = blended;
    if (blended > maxVal) maxVal = blended;
  }

  const normalized = [];
  for (let i = 0; i < barCount; i++) {
    // Slight gamma curve boosts quiet speech syllables without clipping peaks
    const ratio = rawValues[i] / maxVal;
    const shaped = Math.pow(ratio, 0.78);
    normalized.push(Math.max(0.06, Math.min(1, Number(shaped.toFixed(4)))));
  }

  return normalized;
}

/**
 * Normalizes a variable-length array of live recorded peaks to a fixed bar count.
 */
export function resamplePeaks(inputPeaks, targetCount = 160) {
  if (!inputPeaks || inputPeaks.length === 0) {
    return new Array(targetCount).fill(0.12);
  }
  const out = [];
  let maxVal = 0.01;
  for (const v of inputPeaks) {
    if (v > maxVal) maxVal = v;
  }

  for (let i = 0; i < targetCount; i++) {
    const start = Math.floor((i / targetCount) * inputPeaks.length);
    const end = Math.max(start + 1, Math.floor(((i + 1) / targetCount) * inputPeaks.length));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end && j < inputPeaks.length; j++) {
      sum += inputPeaks[j];
      count++;
    }
    const avg = count > 0 ? sum / count : 0.08;
    const norm = Math.pow(avg / maxVal, 0.8);
    out.push(Math.max(0.06, Math.min(1, Number(norm.toFixed(4)))));
  }
  return out;
}

/**
 * Encodes an AudioBuffer into a 16-bit PCM WAV Blob.
 * Eliminates Chromium MediaRecorder WebM Infinity-duration and seeking bugs.
 */
export function audioBufferToWav(audioBuffer) {
  const numChannels = Math.min(2, audioBuffer.numberOfChannels);
  const sampleRate = audioBuffer.sampleRate;
  const length = audioBuffer.length;
  const bytesPerSample = 2;
  const blockAlign = numChannels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const dataSize = length * blockAlign;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeString(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeString(view, 8, 'WAVE');
  writeString(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // AudioFormat = 1 (PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true); // BitsPerSample
  writeString(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  const channels = [];
  for (let c = 0; c < numChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }

  let offset = 44;
  for (let i = 0; i < length; i++) {
    for (let c = 0; c < numChannels; c++) {
      const sample = Math.max(-1, Math.min(1, channels[c][i]));
      view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
      offset += 2;
    }
  }

  return new Blob([buffer], { type: 'audio/wav' });
}

function writeString(view, offset, str) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

/**
 * Generates an expressive ~8.5-second demo audio clip with realistic dynamic phrasing
 * so users can immediately test playback, waveform scrubbing, speed, and export.
 */
export async function generateDemoRecording() {
  const sampleRate = 44100;
  const duration = 8.4;
  const offlineCtx = new OfflineAudioContext(1, Math.floor(sampleRate * duration), sampleRate);

  // Create a master compressor/gain to keep levels balanced
  const master = offlineCtx.createGain();
  master.gain.value = 0.72;
  master.connect(offlineCtx.destination);

  // Rhythmic spoken-word-like harmonic phrases with natural rests and swells
  const phrases = [
    { start: 0.25, len: 0.42, freq: 220, amp: 0.48 },
    { start: 0.72, len: 0.28, freq: 261.63, amp: 0.62 },
    { start: 1.08, len: 0.56, freq: 329.63, amp: 0.85 },
    { start: 1.72, len: 0.34, freq: 293.66, amp: 0.55 },
    // Short breath pause
    { start: 2.45, len: 0.48, freq: 196, amp: 0.45 },
    { start: 2.98, len: 0.64, freq: 246.94, amp: 0.92 },
    { start: 3.68, len: 0.35, freq: 293.66, amp: 0.72 },
    { start: 4.10, len: 0.52, freq: 392.0, amp: 0.98 },
    { start: 4.68, len: 0.24, freq: 329.63, amp: 0.42 },
    // Second phrase with gentle cadence
    { start: 5.32, len: 0.58, freq: 261.63, amp: 0.76 },
    { start: 5.96, len: 0.44, freq: 329.63, amp: 0.88 },
    { start: 6.46, len: 0.62, freq: 392.0, amp: 0.80 },
    { start: 7.16, len: 0.88, freq: 261.63, amp: 0.64 },
  ];

  for (const p of phrases) {
    // Fundamental + warm formant-like harmonics
    const harmonics = [
      { mult: 1, gain: 0.65, type: 'triangle' },
      { mult: 2, gain: 0.25, type: 'sine' },
      { mult: 3, gain: 0.10, type: 'sine' },
    ];

    for (const h of harmonics) {
      const osc = offlineCtx.createOscillator();
      const gain = offlineCtx.createGain();
      osc.type = h.type;
      osc.frequency.setValueAtTime(p.freq * h.mult, p.start);
      // Slight pitch inflection like natural speech/instrument
      osc.frequency.exponentialRampToValueAtTime(p.freq * h.mult * 1.018, p.start + p.len * 0.45);
      osc.frequency.exponentialRampToValueAtTime(p.freq * h.mult * 0.992, p.start + p.len);

      const peakGain = p.amp * h.gain;
      gain.gain.setValueAtTime(0.0001, p.start);
      gain.gain.exponentialRampToValueAtTime(peakGain, p.start + 0.045);
      gain.gain.setValueAtTime(peakGain * 0.85, p.start + p.len * 0.62);
      gain.gain.exponentialRampToValueAtTime(0.0001, p.start + p.len);

      osc.connect(gain);
      gain.connect(master);
      osc.start(p.start);
      osc.stop(p.start + p.len + 0.02);
    }
  }

  const renderedBuffer = await offlineCtx.startRendering();
  const wavBlob = audioBufferToWav(renderedBuffer);
  const peaks = extractPeaks(renderedBuffer, 160);

  return {
    blob: wavBlob,
    peaks,
    duration: renderedBuffer.duration,
    sampleRate: renderedBuffer.sampleRate,
    mimeType: 'audio/wav',
  };
}

export function formatTime(seconds, showTenths = false) {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return showTenths ? '00:00.0' : '00:00';
  }
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  const base = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  if (!showTenths) return base;
  const tenths = Math.floor((seconds % 1) * 10);
  return `${base}.${tenths}`;
}

export function formatDate(timestamp) {
  const date = new Date(timestamp);
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(date);
}

export function sanitizeFilename(title) {
  return (title || 'voice-memo')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'voice-memo';
}
