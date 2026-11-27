import {
  getAllRecordings,
  saveRecording,
  updateRecordingTitle,
  deleteRecording,
} from './storage.js';
import {
  getSupportedMimeType,
  extractPeaks,
  resamplePeaks,
  audioBufferToWav,
  generateDemoRecording,
  formatTime,
  formatDate,
  sanitizeFilename,
} from './audio-utils.js';
import {
  LiveRecorderVisualizer,
  WaveformProgressBar,
  drawMiniWaveform,
} from './waveform.js';

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2];

class VoiceMemoStudio {
  constructor() {
    // DOM References
    this.el = {
      micSelect: document.getElementById('mic-select'),
      importInput: document.getElementById('import-input'),
      importBtn: document.getElementById('import-btn'),
      demoBtn: document.getElementById('demo-btn'),
      emptyDemoBtn: document.getElementById('empty-demo-btn'),

      // Recorder
      recStatusPill: document.getElementById('rec-status-pill'),
      recStatusText: document.getElementById('rec-status-text'),
      levelMeterFill: document.getElementById('level-meter-fill'),
      recTimer: document.getElementById('rec-timer'),
      liveCanvas: document.getElementById('live-waveform'),
      liveHint: document.getElementById('live-hint'),
      micErrorBanner: document.getElementById('mic-error-banner'),
      micErrorText: document.getElementById('mic-error-text'),
      recordBtn: document.getElementById('record-btn'),
      pauseRecBtn: document.getElementById('pause-rec-btn'),
      pauseRecLabel: document.getElementById('pause-rec-label'),
      pauseRecIcon: document.getElementById('pause-rec-icon'),
      discardBtn: document.getElementById('discard-btn'),
      stopSaveBtn: document.getElementById('stop-save-btn'),

      // Playback Deck
      playerFormatBadge: document.getElementById('player-format-badge'),
      activeTitleInput: document.getElementById('active-title-input'),
      activeTrackDate: document.getElementById('active-track-date'),
      downloadBtn: document.getElementById('download-btn'),
      waveformSlider: document.getElementById('waveform-slider'),
      waveformTooltip: document.getElementById('waveform-tooltip'),
      playbackCanvas: document.getElementById('playback-waveform'),
      waveformEmptyOverlay: document.getElementById('waveform-empty-overlay'),
      currentTime: document.getElementById('current-time'),
      totalTime: document.getElementById('total-time'),
      speedBtn: document.getElementById('speed-btn'),
      loopBtn: document.getElementById('loop-btn'),
      skipBackBtn: document.getElementById('skip-back-btn'),
      playPauseBtn: document.getElementById('play-pause-btn'),
      playIcon: document.getElementById('play-icon'),
      pauseIcon: document.getElementById('pause-icon'),
      skipFwdBtn: document.getElementById('skip-fwd-btn'),
      muteBtn: document.getElementById('mute-btn'),
      volIconOn: document.getElementById('vol-icon-on'),
      volIconOff: document.getElementById('vol-icon-off'),
      volumeSlider: document.getElementById('volume-slider'),

      // Library & Notifications
      libraryCount: document.getElementById('library-count'),
      libraryEmpty: document.getElementById('library-empty'),
      libraryList: document.getElementById('library-list'),
      toast: document.getElementById('toast'),
      srStatus: document.getElementById('sr-status'),
    };

    // State
    this.recordings = [];
    this.activeRecordingId = null;
    this.activeObjectUrl = null;
    this.speedIndex = 2; // 1x
    this.isLooping = false;
    this.isPlaying = false;
    this.playbackRafId = null;
    this.toastTimer = null;
    this.lastVolume = 1;

    // Recorder State
    this.recState = 'idle'; // 'idle' | 'recording' | 'paused'
    this.mediaStream = null;
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.livePeaks = [];
    this.shouldDiscardOnStop = false;
    this.audioCtx = null;
    this.analyser = null;
    this.sourceNode = null;
    this.recRafId = null;
    this.recElapsedMs = 0;
    this.recSegmentStart = 0;
    this.lastLiveSamplePush = 0;

    // Audio Element
    this.audio = new Audio();
    this.audio.preload = 'auto';
    this.setPreservesPitch(true);

    // Visualizers
    this.liveVisualizer = new LiveRecorderVisualizer(this.el.liveCanvas);
    this.waveformBar = new WaveformProgressBar(
      this.el.waveformSlider,
      this.el.playbackCanvas,
      this.el.waveformTooltip,
      {
        onSeek: (targetSeconds) => this.seekTo(targetSeconds),
        onTogglePlay: () => this.togglePlayPause(),
      }
    );

    this.miniCanvases = new Map();

    this.init();
  }

  async init() {
    this.bindAudioEvents();
    this.bindUIEvents();
    await this.refreshMicrophones();
    await this.loadLibrary();

    if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
      navigator.mediaDevices.addEventListener('devicechange', () => {
        this.refreshMicrophones();
      });
    }
  }

  setPreservesPitch(enabled) {
    if ('preservesPitch' in this.audio) this.audio.preservesPitch = enabled;
    if ('webkitPreservesPitch' in this.audio) this.audio.webkitPreservesPitch = enabled;
    if ('mozPreservesPitch' in this.audio) this.audio.mozPreservesPitch = enabled;
  }

  getAudioContext() {
    if (!this.audioCtx || this.audioCtx.state === 'closed') {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this.audioCtx = new Ctx();
    }
    if (this.audioCtx.state === 'suspended') {
      this.audioCtx.resume().catch(() => {});
    }
    return this.audioCtx;
  }

  async refreshMicrophones() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.enumerateDevices) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === 'audioinput');
      const currentVal = this.el.micSelect.value;

      this.el.micSelect.innerHTML = '';
      const defaultOpt = document.createElement('option');
      defaultOpt.value = '';
      defaultOpt.textContent = 'Default Microphone';
      this.el.micSelect.appendChild(defaultOpt);

      inputs.forEach((device, idx) => {
        if (!device.deviceId || device.deviceId === 'default') return;
        const opt = document.createElement('option');
        opt.value = device.deviceId;
        opt.textContent = device.label || `Microphone ${idx + 1}`;
        this.el.micSelect.appendChild(opt);
      });

      if (currentVal && Array.from(this.el.micSelect.options).some((o) => o.value === currentVal)) {
        this.el.micSelect.value = currentVal;
      }
    } catch {
      // Ignore device enumeration errors prior to permission
    }
  }

  bindAudioEvents() {
    this.audio.addEventListener('play', () => {
      this.isPlaying = true;
      this.updatePlayButtonUI();
      this.startPlaybackLoop();
    });

    this.audio.addEventListener('pause', () => {
      this.isPlaying = false;
      this.updatePlayButtonUI();
      this.stopPlaybackLoop();
      this.syncPlaybackPosition();
    });

    this.audio.addEventListener('ended', () => {
      if (this.isLooping) {
        this.audio.currentTime = 0;
        this.audio.play().catch(() => {});
        return;
      }
      this.isPlaying = false;
      this.stopPlaybackLoop();
      const active = this.getActiveRecording();
      const dur = this.getEffectiveDuration(active);
      this.waveformBar.setTime(dur);
      this.el.currentTime.textContent = formatTime(dur, true);
      this.updatePlayButtonUI();
      this.updateActiveMiniWaveform(1);
    });

    this.audio.addEventListener('loadedmetadata', () => {
      const active = this.getActiveRecording();
      if (!active) return;
      const dur = this.getEffectiveDuration(active);
      this.el.totalTime.textContent = formatTime(dur, true);
      this.waveformBar.setTrack(active.peaks, dur);
    });
  }

  bindUIEvents() {
    // Recorder controls
    this.el.recordBtn.addEventListener('click', () => {
      if (this.recState === 'idle') {
        this.startRecording();
      } else {
        this.stopRecording(false);
      }
    });

    this.el.pauseRecBtn.addEventListener('click', () => {
      if (this.recState === 'recording') {
        this.pauseRecording();
      } else if (this.recState === 'paused') {
        this.resumeRecording();
      }
    });

    this.el.stopSaveBtn.addEventListener('click', () => {
      if (this.recState !== 'idle') {
        this.stopRecording(false);
      }
    });

    this.el.discardBtn.addEventListener('click', () => {
      if (this.recState !== 'idle') {
        this.stopRecording(true);
      }
    });

    // Import & Demo
    this.el.importBtn.addEventListener('click', () => {
      this.el.importInput.click();
    });

    this.el.importInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) {
        await this.importAudioFile(file);
      }
      this.el.importInput.value = '';
    });

    const handleDemo = async () => {
      await this.createAndLoadDemo();
    };
    this.el.demoBtn.addEventListener('click', handleDemo);
    this.el.emptyDemoBtn.addEventListener('click', handleDemo);

    // Playback controls
    this.el.playPauseBtn.addEventListener('click', () => this.togglePlayPause());
    this.el.skipBackBtn.addEventListener('click', () => this.skipBy(-5));
    this.el.skipFwdBtn.addEventListener('click', () => this.skipBy(5));

    this.el.speedBtn.addEventListener('click', () => {
      this.speedIndex = (this.speedIndex + 1) % SPEEDS.length;
      const rate = SPEEDS[this.speedIndex];
      this.audio.playbackRate = rate;
      this.setPreservesPitch(true);
      this.el.speedBtn.textContent = `${rate}×`;
      this.el.speedBtn.classList.toggle('is-active', rate !== 1);
      this.el.speedBtn.setAttribute('aria-label', `Playback speed ${rate}x. Click to change speed.`);
      this.announce(`Playback speed set to ${rate} times`);
    });

    this.el.loopBtn.addEventListener('click', () => {
      this.isLooping = !this.isLooping;
      this.audio.loop = this.isLooping;
      this.el.loopBtn.classList.toggle('is-active', this.isLooping);
      this.el.loopBtn.setAttribute('aria-pressed', String(this.isLooping));
      this.announce(this.isLooping ? 'Loop enabled' : 'Loop disabled');
    });

    this.el.volumeSlider.addEventListener('input', (e) => {
      const val = Number(e.target.value);
      this.audio.volume = val;
      this.audio.muted = val === 0;
      if (val > 0) this.lastVolume = val;
      this.updateMuteUI();
    });

    this.el.muteBtn.addEventListener('click', () => {
      if (this.audio.muted || this.audio.volume === 0) {
        this.audio.muted = false;
        const restore = this.lastVolume > 0 ? this.lastVolume : 1;
        this.audio.volume = restore;
        this.el.volumeSlider.value = String(restore);
      } else {
        this.lastVolume = this.audio.volume;
        this.audio.muted = true;
        this.el.volumeSlider.value = '0';
      }
      this.updateMuteUI();
    });

    this.el.downloadBtn.addEventListener('click', () => {
      const active = this.getActiveRecording();
      if (active) this.downloadRecording(active);
    });

    // Inline title editing
    this.el.activeTitleInput.addEventListener('change', async () => {
      const active = this.getActiveRecording();
      if (!active) return;
      const nextTitle = this.el.activeTitleInput.value.trim() || active.title;
      this.el.activeTitleInput.value = nextTitle;
      if (nextTitle === active.title) return;
      active.title = nextTitle;
      await updateRecordingTitle(active.id, nextTitle);
      this.renderLibrary();
      this.showToast('Recording renamed');
    });

    this.el.activeTitleInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        this.el.activeTitleInput.blur();
      }
    });

    // Global keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      const tag = document.activeElement?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === ' ' && document.activeElement !== this.el.waveformSlider) {
        if (this.getActiveRecording()) {
          e.preventDefault();
          this.togglePlayPause();
        }
      } else if (e.key.toLowerCase() === 'r') {
        e.preventDefault();
        if (this.recState === 'idle') {
          this.startRecording();
        } else {
          this.stopRecording(false);
        }
      } else if (e.key.toLowerCase() === 'l') {
        if (this.getActiveRecording()) {
          this.el.loopBtn.click();
        }
      } else if (e.key.toLowerCase() === 'm') {
        if (this.getActiveRecording()) {
          this.el.muteBtn.click();
        }
      } else if (
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight') &&
        document.activeElement !== this.el.waveformSlider
      ) {
        if (this.getActiveRecording()) {
          e.preventDefault();
          const delta = (e.shiftKey ? 1 : 5) * (e.key === 'ArrowRight' ? 1 : -1);
          this.skipBy(delta);
        }
      }
    });
  }

  /* ===================== RECORDING ENGINE ===================== */

  async startRecording() {
    this.hideMicError();

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      this.showMicError(
        'Microphone recording is not supported in this browser context. Try Demo Sample or Import Audio.'
      );
      return;
    }

    if (typeof MediaRecorder === 'undefined') {
      this.showMicError(
        'MediaRecorder is unavailable in this browser. Try Demo Sample or Import Audio.'
      );
      return;
    }

    // Pause playback to avoid feedback bleed
    if (this.isPlaying) {
      this.audio.pause();
    }

    try {
      const selectedDeviceId = this.el.micSelect.value;
      const audioConstraints = {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      };
      if (selectedDeviceId) {
        audioConstraints.deviceId = { exact: selectedDeviceId };
      }

      this.mediaStream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      await this.refreshMicrophones();

      const mimeType = getSupportedMimeType();
      this.recordedChunks = [];
      this.livePeaks = [];
      this.shouldDiscardOnStop = false;

      this.mediaRecorder = mimeType
        ? new MediaRecorder(this.mediaStream, { mimeType })
        : new MediaRecorder(this.mediaStream);

      this.mediaRecorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          this.recordedChunks.push(event.data);
        }
      };

      this.mediaRecorder.onstop = () => {
        this.handleRecordingStopped();
      };

      // Live Web Audio Analyser for level meter + scrolling live waveform
      const ctx = this.getAudioContext();
      this.sourceNode = ctx.createMediaStreamSource(this.mediaStream);
      this.analyser = ctx.createAnalyser();
      this.analyser.fftSize = 1024;
      this.analyser.smoothingTimeConstant = 0.72;
      this.sourceNode.connect(this.analyser);

      this.mediaRecorder.start(100);
      this.recState = 'recording';
      this.recElapsedMs = 0;
      this.recSegmentStart = performance.now();
      this.lastLiveSamplePush = 0;

      this.liveVisualizer.setState('recording');
      this.updateRecorderUI();
      this.startLiveMonitorLoop();
      this.announce('Recording started');
    } catch (err) {
      this.cleanupRecordingMedia();
      let msg = 'Unable to access microphone. ';
      if (err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError')) {
        msg = 'Microphone permission was denied. Allow microphone access in your browser settings, or try Demo Sample.';
      } else if (err && (err.name === 'NotFoundError' || err.name === 'DevicesNotFoundError')) {
        msg = 'No microphone was detected on this device. Connect a mic or click Demo Sample to try playback.';
      } else if (err && err.message) {
        msg += err.message;
      }
      this.showMicError(msg);
      this.announce(msg);
    }
  }

  pauseRecording() {
    if (this.recState !== 'recording' || !this.mediaRecorder) return;
    if (this.mediaRecorder.state === 'recording' && typeof this.mediaRecorder.pause === 'function') {
      this.mediaRecorder.pause();
    }
    this.recElapsedMs += performance.now() - this.recSegmentStart;
    this.recState = 'paused';
    this.liveVisualizer.setState('paused');
    this.el.levelMeterFill.style.width = '0%';
    this.updateRecorderUI();
    this.announce('Recording paused');
  }

  resumeRecording() {
    if (this.recState !== 'paused' || !this.mediaRecorder) return;
    if (this.mediaRecorder.state === 'paused' && typeof this.mediaRecorder.resume === 'function') {
      this.mediaRecorder.resume();
    }
    this.recSegmentStart = performance.now();
    this.recState = 'recording';
    this.liveVisualizer.setState('recording');
    this.updateRecorderUI();
    this.announce('Recording resumed');
  }

  stopRecording(discard = false) {
    if (this.recState === 'idle') return;
    this.shouldDiscardOnStop = discard;

    if (this.recState === 'recording') {
      this.recElapsedMs += performance.now() - this.recSegmentStart;
    }

    this.stopLiveMonitorLoop();
    this.recState = 'idle';
    this.el.levelMeterFill.style.width = '0%';
    this.liveVisualizer.setState('idle');
    this.updateRecorderUI();

    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      this.mediaRecorder.stop();
    } else {
      this.cleanupRecordingMedia();
    }
  }

  async handleRecordingStopped() {
    const discard = this.shouldDiscardOnStop;
    const chunks = this.recordedChunks.slice();
    const fallbackDuration = Math.max(0.1, this.recElapsedMs / 1000);
    const fallbackPeaks = this.livePeaks.slice();
    const mimeType = this.mediaRecorder?.mimeType || chunks[0]?.type || 'audio/webm';

    this.cleanupRecordingMedia();
    this.el.recTimer.textContent = '00:00.0';

    if (discard || chunks.length === 0) {
      this.showToast('Recording discarded');
      this.announce('Recording discarded');
      return;
    }

    const rawBlob = new Blob(chunks, { type: mimeType });
    const title = this.generateNextMemoTitle();

    try {
      const processed = await this.decodeAndPrepareBlob(rawBlob, {
        convertToWav: true,
        fallbackDuration,
        fallbackPeaks,
      });

      const recording = {
        id: crypto.randomUUID ? crypto.randomUUID() : `rec-${Date.now()}`,
        title,
        createdAt: Date.now(),
        duration: processed.duration,
        sampleRate: processed.sampleRate,
        mimeType: processed.mimeType,
        peaks: processed.peaks,
        blob: processed.blob,
      };

      await saveRecording(recording);
      this.recordings.unshift(recording);
      this.renderLibrary();
      this.selectRecording(recording.id, false);
      this.showToast(`Saved "${recording.title}"`);
      this.announce(`Saved ${recording.title}, duration ${formatTime(recording.duration)}`);
    } catch (err) {
      console.error('Failed to process recording:', err);
      this.showToast('Could not save recording');
    }
  }

  async decodeAndPrepareBlob(blob, { convertToWav = false, fallbackDuration = 1, fallbackPeaks = [] } = {}) {
    try {
      const arrayBuffer = await blob.arrayBuffer();
      const ctx = this.getAudioContext();
      const audioBuffer = await ctx.decodeAudioData(arrayBuffer.slice(0));
      const peaks = extractPeaks(audioBuffer, 160);
      const outBlob = convertToWav ? audioBufferToWav(audioBuffer) : blob;
      return {
        blob: outBlob,
        peaks,
        duration: audioBuffer.duration,
        sampleRate: audioBuffer.sampleRate,
        mimeType: outBlob.type || blob.type || 'audio/wav',
      };
    } catch {
      return {
        blob,
        peaks: resamplePeaks(fallbackPeaks, 160),
        duration: fallbackDuration,
        sampleRate: 44100,
        mimeType: blob.type || 'audio/webm',
      };
    }
  }

  startLiveMonitorLoop() {
    this.stopLiveMonitorLoop();
    const timeData = new Uint8Array(this.analyser ? this.analyser.fftSize : 1024);

    const tick = (now) => {
      if (this.recState === 'idle') return;

      if (this.recState === 'recording') {
        const elapsed = this.recElapsedMs + (now - this.recSegmentStart);
        this.el.recTimer.textContent = formatTime(elapsed / 1000, true);

        if (this.analyser) {
          this.analyser.getByteTimeDomainData(timeData);
          let sumSq = 0;
          let peak = 0;
          for (let i = 0; i < timeData.length; i++) {
            const centered = (timeData[i] - 128) / 128;
            const abs = Math.abs(centered);
            if (abs > peak) peak = abs;
            sumSq += centered * centered;
          }
          const rms = Math.sqrt(sumSq / timeData.length);
          const visualLevel = Math.min(1, Math.pow(rms * 2.8 + peak * 0.45, 0.85));

          this.el.levelMeterFill.style.width = `${Math.round(visualLevel * 100)}%`;

          if (now - this.lastLiveSamplePush >= 48) {
            this.lastLiveSamplePush = now;
            this.livePeaks.push(Math.max(0.05, visualLevel));
            this.liveVisualizer.pushAmplitude(visualLevel);
          }
        }
      }

      this.recRafId = requestAnimationFrame(tick);
    };

    this.recRafId = requestAnimationFrame(tick);
  }

  stopLiveMonitorLoop() {
    if (this.recRafId !== null) {
      cancelAnimationFrame(this.recRafId);
      this.recRafId = null;
    }
  }

  cleanupRecordingMedia() {
    this.stopLiveMonitorLoop();
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {}
      this.sourceNode = null;
    }
    this.analyser = null;
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    this.mediaRecorder = null;
  }

  updateRecorderUI() {
    const isIdle = this.recState === 'idle';
    const isRecording = this.recState === 'recording';
    const isPaused = this.recState === 'paused';

    this.el.recordBtn.classList.toggle('is-recording', !isIdle);
    this.el.recordBtn.setAttribute('aria-pressed', String(!isIdle));
    this.el.recordBtn.setAttribute(
      'aria-label',
      isIdle ? 'Start recording' : 'Stop and save recording'
    );

    this.el.pauseRecBtn.disabled = isIdle;
    this.el.discardBtn.disabled = isIdle;
    this.el.stopSaveBtn.disabled = isIdle;
    this.el.liveHint.hidden = !isIdle;

    this.el.recStatusPill.classList.remove('status-ready', 'status-recording', 'status-paused');
    if (isRecording) {
      this.el.recStatusPill.classList.add('status-recording');
      this.el.recStatusText.textContent = 'Recording';
      this.el.pauseRecLabel.textContent = 'Pause';
      this.el.pauseRecBtn.setAttribute('aria-label', 'Pause recording');
      this.el.pauseRecIcon.innerHTML =
        '<rect x="6" y="5" width="4" height="14" rx="1.2" fill="currentColor" /><rect x="14" y="5" width="4" height="14" rx="1.2" fill="currentColor" />';
    } else if (isPaused) {
      this.el.recStatusPill.classList.add('status-paused');
      this.el.recStatusText.textContent = 'Paused';
      this.el.pauseRecLabel.textContent = 'Resume';
      this.el.pauseRecBtn.setAttribute('aria-label', 'Resume recording');
      this.el.pauseRecIcon.innerHTML =
        '<path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" />';
    } else {
      this.el.recStatusPill.classList.add('status-ready');
      this.el.recStatusText.textContent = 'Ready';
      this.el.pauseRecLabel.textContent = 'Pause';
      this.el.pauseRecBtn.setAttribute('aria-label', 'Pause recording');
    }
  }

  /* ===================== IMPORT & DEMO ===================== */

  async importAudioFile(file) {
    try {
      this.showToast(`Importing "${file.name}"…`);
      const processed = await this.decodeAndPrepareBlob(file, {
        convertToWav: false,
        fallbackDuration: 0,
      });

      const baseName = file.name.replace(/\.[^.]+$/, '') || 'Imported Audio';
      const recording = {
        id: crypto.randomUUID ? crypto.randomUUID() : `imp-${Date.now()}`,
        title: baseName,
        createdAt: Date.now(),
        duration: processed.duration,
        sampleRate: processed.sampleRate,
        mimeType: processed.mimeType,
        peaks: processed.peaks,
        blob: processed.blob,
      };

      await saveRecording(recording);
      this.recordings.unshift(recording);
      this.renderLibrary();
      this.selectRecording(recording.id, false);
      this.showToast(`Imported "${recording.title}"`);
      this.announce(`Imported ${recording.title}`);
    } catch (err) {
      console.error('Import failed:', err);
      this.showToast('Unable to decode that audio file');
    }
  }

  async createAndLoadDemo() {
    try {
      this.el.demoBtn.disabled = true;
      this.el.emptyDemoBtn.disabled = true;
      const demo = await generateDemoRecording();
      const recording = {
        id: crypto.randomUUID ? crypto.randomUUID() : `demo-${Date.now()}`,
        title: `Studio Demo Take #${this.recordings.length + 1}`,
        createdAt: Date.now(),
        duration: demo.duration,
        sampleRate: demo.sampleRate,
        mimeType: demo.mimeType,
        peaks: demo.peaks,
        blob: demo.blob,
      };

      await saveRecording(recording);
      this.recordings.unshift(recording);
      this.renderLibrary();
      this.selectRecording(recording.id, false);
      this.showToast('Demo sample ready — press Play or scrub the waveform');
      this.announce(`Loaded ${recording.title}`);
    } catch (err) {
      console.error('Demo generation failed:', err);
      this.showToast('Could not generate demo audio');
    } finally {
      this.el.demoBtn.disabled = false;
      this.el.emptyDemoBtn.disabled = false;
    }
  }

  /* ===================== PLAYBACK ENGINE ===================== */

  async loadLibrary() {
    try {
      this.recordings = await getAllRecordings();
    } catch (err) {
      console.error('Failed to open IndexedDB:', err);
      this.recordings = [];
    }
    this.renderLibrary();
    if (this.recordings.length > 0) {
      this.selectRecording(this.recordings[0].id, false);
    } else {
      this.clearPlayer();
    }
  }

  getActiveRecording() {
    return this.recordings.find((r) => r.id === this.activeRecordingId) || null;
  }

  getEffectiveDuration(recording) {
    if (Number.isFinite(this.audio.duration) && this.audio.duration > 0) {
      return this.audio.duration;
    }
    return recording?.duration || 0;
  }

  selectRecording(id, autoPlay = false) {
    const rec = this.recordings.find((r) => r.id === id);
    if (!rec) return;

    const isSameTrack = this.activeRecordingId === id;
    if (isSameTrack) {
      if (autoPlay) this.togglePlayPause();
      return;
    }

    this.audio.pause();
    this.stopPlaybackLoop();
    this.revokeActiveUrl();

    this.activeRecordingId = rec.id;
    this.activeObjectUrl = URL.createObjectURL(rec.blob);
    this.audio.src = this.activeObjectUrl;
    this.audio.playbackRate = SPEEDS[this.speedIndex];
    this.audio.loop = this.isLooping;
    this.setPreservesPitch(true);

    // Update UI metadata
    this.el.activeTitleInput.disabled = false;
    this.el.activeTitleInput.value = rec.title;
    this.el.activeTrackDate.textContent = formatDate(rec.createdAt);

    const extLabel = this.getFormatLabel(rec.mimeType);
    const khz = rec.sampleRate ? `${(rec.sampleRate / 1000).toFixed(1)} kHz` : '44.1 kHz';
    this.el.playerFormatBadge.textContent = `${extLabel} · ${khz}`;
    this.el.playerFormatBadge.hidden = false;

    this.el.waveformEmptyOverlay.hidden = true;
    this.el.currentTime.textContent = formatTime(0, true);
    this.el.totalTime.textContent = formatTime(rec.duration, true);

    this.waveformBar.setTrack(rec.peaks, rec.duration);
    this.setPlayerControlsEnabled(true);
    this.updatePlayButtonUI();
    this.renderLibrary();

    if (autoPlay) {
      this.audio.play().catch(() => {});
    }
  }

  clearPlayer() {
    this.audio.pause();
    this.stopPlaybackLoop();
    this.revokeActiveUrl();
    this.audio.removeAttribute('src');
    this.audio.load();

    this.activeRecordingId = null;
    this.isPlaying = false;

    this.el.activeTitleInput.value = '';
    this.el.activeTitleInput.disabled = true;
    this.el.activeTrackDate.textContent = '';
    this.el.playerFormatBadge.hidden = true;
    this.el.waveformEmptyOverlay.hidden = false;
    this.el.currentTime.textContent = '00:00.0';
    this.el.totalTime.textContent = '00:00.0';

    this.waveformBar.clear();
    this.setPlayerControlsEnabled(false);
    this.updatePlayButtonUI();
  }

  setPlayerControlsEnabled(enabled) {
    this.el.playPauseBtn.disabled = !enabled;
    this.el.skipBackBtn.disabled = !enabled;
    this.el.skipFwdBtn.disabled = !enabled;
    this.el.speedBtn.disabled = !enabled;
    this.el.loopBtn.disabled = !enabled;
    this.el.muteBtn.disabled = !enabled;
    this.el.volumeSlider.disabled = !enabled;
    this.el.downloadBtn.disabled = !enabled;
  }

  togglePlayPause() {
    const active = this.getActiveRecording();
    if (!active) return;

    if (this.audio.paused) {
      const dur = this.getEffectiveDuration(active);
      if (dur > 0 && this.audio.currentTime >= dur - 0.05) {
        this.audio.currentTime = 0;
      }
      this.audio.play().catch((err) => {
        console.error('Playback error:', err);
        this.showToast('Unable to play audio');
      });
    } else {
      this.audio.pause();
    }
  }

  seekTo(targetSeconds) {
    const active = this.getActiveRecording();
    if (!active) return;
    const dur = this.getEffectiveDuration(active);
    const clamped = Math.max(0, Math.min(dur, targetSeconds));

    try {
      this.audio.currentTime = clamped;
    } catch {
      // Audio metadata may still be loading
    }

    this.el.currentTime.textContent = formatTime(clamped, true);
    const ratio = dur > 0 ? clamped / dur : 0;
    this.updateActiveMiniWaveform(ratio);
  }

  skipBy(deltaSeconds) {
    const active = this.getActiveRecording();
    if (!active) return;
    const next = (this.audio.currentTime || 0) + deltaSeconds;
    this.seekTo(next);
    this.waveformBar.setTime(Math.max(0, Math.min(this.getEffectiveDuration(active), next)));
  }

  startPlaybackLoop() {
    this.stopPlaybackLoop();
    const step = () => {
      if (!this.isPlaying) return;
      this.syncPlaybackPosition();
      this.playbackRafId = requestAnimationFrame(step);
    };
    this.playbackRafId = requestAnimationFrame(step);
  }

  stopPlaybackLoop() {
    if (this.playbackRafId !== null) {
      cancelAnimationFrame(this.playbackRafId);
      this.playbackRafId = null;
    }
  }

  syncPlaybackPosition() {
    const active = this.getActiveRecording();
    if (!active) return;
    const dur = this.getEffectiveDuration(active);
    const now = Math.min(dur, this.audio.currentTime || 0);
    this.el.currentTime.textContent = formatTime(now, true);
    this.waveformBar.setTime(now);
    this.updateActiveMiniWaveform(dur > 0 ? now / dur : 0);
  }

  updateActiveMiniWaveform(progress) {
    if (!this.activeRecordingId) return;
    const canvas = this.miniCanvases.get(this.activeRecordingId);
    const active = this.getActiveRecording();
    if (canvas && active) {
      drawMiniWaveform(canvas, active.peaks, progress, true);
    }
  }

  updatePlayButtonUI() {
    this.el.playIcon.toggleAttribute('hidden', this.isPlaying);
    this.el.pauseIcon.toggleAttribute('hidden', !this.isPlaying);
    this.el.playPauseBtn.setAttribute('aria-label', this.isPlaying ? 'Pause recording' : 'Play recording');

    // Sync active list item icon
    if (this.activeRecordingId) {
      const active = this.getActiveRecording();
      const titleSuffix = active ? ` ${active.title}` : '';
      const activeItem = this.el.libraryList.querySelector(
        `[data-id="${CSS.escape(this.activeRecordingId)}"] .mini-play-btn`
      );
      if (activeItem) {
        activeItem.innerHTML = this.isPlaying ? this.getPauseSvg(14) : this.getPlaySvg(14);
        activeItem.setAttribute(
          'aria-label',
          this.isPlaying ? `Pause${titleSuffix}` : `Play${titleSuffix}`
        );
      }
    }
  }

  updateMuteUI() {
    const isMuted = this.audio.muted || this.audio.volume === 0;
    this.el.volIconOn.toggleAttribute('hidden', isMuted);
    this.el.volIconOff.toggleAttribute('hidden', !isMuted);
    this.el.muteBtn.setAttribute('aria-pressed', String(isMuted));
    this.el.muteBtn.setAttribute('aria-label', isMuted ? 'Unmute audio' : 'Mute audio');
  }

  revokeActiveUrl() {
    if (this.activeObjectUrl) {
      URL.revokeObjectURL(this.activeObjectUrl);
      this.activeObjectUrl = null;
    }
  }

  /* ===================== LIBRARY RENDERING ===================== */

  renderLibrary() {
    this.el.libraryCount.textContent = String(this.recordings.length);
    this.el.libraryEmpty.hidden = this.recordings.length > 0;
    this.el.libraryList.innerHTML = '';
    this.miniCanvases.clear();

    const activeDur = this.getEffectiveDuration(this.getActiveRecording());
    const activeProgress = activeDur > 0 ? (this.audio.currentTime || 0) / activeDur : 0;

    for (const rec of this.recordings) {
      const isActive = rec.id === this.activeRecordingId;
      const li = document.createElement('li');
      li.className = `recording-item${isActive ? ' is-active' : ''}`;
      li.dataset.id = rec.id;

      const topRow = document.createElement('div');
      topRow.className = 'recording-item-top';

      const info = document.createElement('div');
      info.className = 'recording-info';

      const name = document.createElement('p');
      name.className = 'recording-name';
      name.textContent = rec.title;

      const sub = document.createElement('p');
      sub.className = 'recording-sub';
      sub.innerHTML = `<span>${formatDate(rec.createdAt)}</span><span>·</span><span class="timecode">${formatTime(rec.duration)}</span>`;

      info.append(name, sub);

      const actions = document.createElement('div');
      actions.className = 'recording-actions';

      const dlBtn = document.createElement('button');
      dlBtn.type = 'button';
      dlBtn.className = 'icon-action-btn';
      dlBtn.setAttribute('aria-label', `Download ${rec.title}`);
      dlBtn.innerHTML =
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 4v12m0 0-4-4m4 4 4-4M4 17v2a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>';
      dlBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.downloadRecording(rec);
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'icon-action-btn delete-btn';
      delBtn.setAttribute('aria-label', `Delete ${rec.title}`);
      delBtn.innerHTML =
        '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m-1 0v13a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V6h10Z" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>';
      delBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        await this.removeRecording(rec.id);
      });

      actions.append(dlBtn, delBtn);
      topRow.append(info, actions);

      // Sparkline row
      const sparkRow = document.createElement('div');
      sparkRow.className = 'recording-sparkline-row';

      const miniPlayBtn = document.createElement('button');
      miniPlayBtn.type = 'button';
      miniPlayBtn.className = 'mini-play-btn';
      const showPause = isActive && this.isPlaying;
      miniPlayBtn.setAttribute('aria-label', showPause ? `Pause ${rec.title}` : `Play ${rec.title}`);
      miniPlayBtn.innerHTML = showPause ? this.getPauseSvg(14) : this.getPlaySvg(14);
      miniPlayBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (isActive) {
          this.togglePlayPause();
        } else {
          this.selectRecording(rec.id, true);
        }
      });

      const miniWrap = document.createElement('div');
      miniWrap.className = 'mini-waveform-wrap';

      const miniCanvas = document.createElement('canvas');
      miniCanvas.className = 'mini-waveform-canvas';
      miniCanvas.setAttribute('aria-hidden', 'true');
      this.miniCanvases.set(rec.id, miniCanvas);
      miniWrap.appendChild(miniCanvas);

      sparkRow.append(miniPlayBtn, miniWrap);
      li.append(topRow, sparkRow);

      li.addEventListener('click', () => {
        this.selectRecording(rec.id, false);
      });

      this.el.libraryList.appendChild(li);

      // Draw sparkline after layout
      requestAnimationFrame(() => {
        drawMiniWaveform(miniCanvas, rec.peaks, isActive ? activeProgress : 0, isActive);
      });
    }
  }

  async removeRecording(id) {
    const rec = this.recordings.find((r) => r.id === id);
    if (!rec) return;

    await deleteRecording(id);
    this.recordings = this.recordings.filter((r) => r.id !== id);

    if (this.activeRecordingId === id) {
      if (this.recordings.length > 0) {
        this.selectRecording(this.recordings[0].id, false);
      } else {
        this.clearPlayer();
      }
    }

    this.renderLibrary();
    this.showToast(`Deleted "${rec.title}"`);
    this.announce(`Deleted ${rec.title}`);
  }

  downloadRecording(rec) {
    const ext = this.getExtensionFromMime(rec.mimeType);
    const url = URL.createObjectURL(rec.blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${sanitizeFilename(rec.title)}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    this.showToast(`Downloading "${rec.title}.${ext}"`);
  }

  /* ===================== HELPERS ===================== */

  generateNextMemoTitle() {
    let maxNum = 0;
    for (const r of this.recordings) {
      const m = /^Voice Memo #(\d+)$/i.exec(r.title);
      if (m) maxNum = Math.max(maxNum, Number(m[1]));
    }
    return `Voice Memo #${maxNum + 1}`;
  }

  getFormatLabel(mimeType = '') {
    const lower = mimeType.toLowerCase();
    if (lower.includes('wav')) return 'WAV';
    if (lower.includes('mpeg') || lower.includes('mp3')) return 'MP3';
    if (lower.includes('mp4') || lower.includes('m4a')) return 'M4A';
    if (lower.includes('ogg')) return 'OGG';
    if (lower.includes('webm')) return 'WEBM';
    return 'AUDIO';
  }

  getExtensionFromMime(mimeType = '') {
    const lower = mimeType.toLowerCase();
    if (lower.includes('wav')) return 'wav';
    if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
    if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
    if (lower.includes('ogg')) return 'ogg';
    if (lower.includes('webm')) return 'webm';
    return 'wav';
  }

  getPlaySvg(size = 14) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M8 5.5v13l11-6.5-11-6.5Z" fill="currentColor" /></svg>`;
  }

  getPauseSvg(size = 14) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="6.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" /><rect x="13.5" y="5" width="4" height="14" rx="1.2" fill="currentColor" /></svg>`;
  }

  showMicError(message) {
    this.el.micErrorText.textContent = message;
    this.el.micErrorBanner.hidden = false;
  }

  hideMicError() {
    this.el.micErrorBanner.hidden = true;
  }

  showToast(message) {
    this.el.toast.textContent = message;
    this.el.toast.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => {
      this.el.toast.hidden = true;
    }, 3000);
  }

  announce(message) {
    this.el.srStatus.textContent = '';
    requestAnimationFrame(() => {
      this.el.srStatus.textContent = message;
    });
  }
}

new VoiceMemoStudio();
