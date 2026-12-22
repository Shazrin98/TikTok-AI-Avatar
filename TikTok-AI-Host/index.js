import fs from 'fs';
import path from 'path';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { TikTokLiveConnection, WebcastEvent } from 'tiktok-live-connector';
import dotenv from 'dotenv';
import { LiveQuestionQueue, generateAvatarReply } from './brain.js';
import { generateElevenLabsAudio } from './voice_avatar.js';
import { withPausedMpv } from './mpv_ipc.js';
import { setPipMode, writePipState } from './pip_controller.js';

dotenv.config({ quiet: true });

const execFileAsync = promisify(execFile);
const configPath = process.argv[2] || process.env.PROJECT_CONFIG || './projects/ara_grove.json';
const projectData = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
const tiktokUsername = projectData.tiktok_username || process.env.TIKTOK_USERNAME;
const audioFileName = `reply_${(tiktokUsername || 'default').replace(/[^a-z0-9]/gi, '_')}.mp3`;
const pitchIntervalMs = Number(projectData.pitch_interval_ms) || 240_000;
const maxAudioWaitMs = Number(projectData.max_audio_wait_ms) || 90_000;
const quietHours = projectData.quiet_hours || null; // optional
const disablePeriodicPitches = Boolean(projectData.disable_periodic_pitches);
const mpvPipePath = projectData.mpv_pipe_path || '\\\\.\\pipe\\mpv-aragrove';
const autoLaunchMpv = projectData.auto_launch_mpv !== false;
const mpvExePath = projectData.mpv_exe_path || 'C:\\Program Files\\MPV Player\\mpv.exe';
const mpvPlaylistPath =
  projectData.mpv_playlist_path ||
  'C:\\Users\\jack-\\OneDrive\\Desktop\\AI Ara Grove Media\\For Tiktok Live\\playlist.m3u';
const mpvTitle = projectData.mpv_title || 'MPV-Main-Slides';
const mpvGeometry = projectData.mpv_geometry || '540x960';
const pipTitle = projectData.pip_title || 'MPV-PIP-Avatar';
const pipGeometry = projectData.pip_geometry || '540x960';
const pipMute = projectData.pip_mute !== false;

const questionQueue = new LiveQuestionQueue();
let isSpeaking = false;
let lastSpokeAt = Date.now();
let pitchIndex = 0;
let isShuttingDown = false;
let reconnectTimer = null;
let reconnectAttempt = 0;
let tiktokConnection = null;

let isStreamLive = false;
let lastRoomId = null;
const recentCommentMap = new Map();
const DEDUPE_WINDOW_MS = 90_000;

const pipStatePath = projectData.pip_state_path || './pip_state.json';
const pipPipePath = projectData.pip_pipe_path || '';
const pipAssetA = projectData.pip_asset_a || '';
const pipAssetB = projectData.pip_asset_b || '';

let pipMpvProcess = null;
const autoLaunchPip = projectData.pip_auto_launch === true;
writePipState('idle', { assetAPath: pipAssetA, assetBPath: pipAssetB, statePath: pipStatePath });

const PERIODIC_PITCHES = Array.isArray(projectData.periodic_pitches) && projectData.periodic_pitches.length > 0
  ? projectData.periodic_pitches
  : [
    'Hai semua yang baru masuk live! Rumah teres setingkat Freehold di Ara Grove Batang Kali, harga nett bermula RM297,000 selepas rebat 10%! Isi borang kat bawah untuk dapatkan e-Brochure lengkap, Floor Plan, & semak kelayakan loan percuma (tak perlu komitmen)!',
    'Nak cari rumah landed pertama di Selangor tanpa bayar maintenance fee bulanan? Ara Grove Batang Kali ni Individual Title dan siap fully extended! Tekan borang kat bawah sekarang untuk tengok floor plan penuh.',
    'Untuk yang ulang-alik kerja KL, Ara Grove ni cuma 1.7 kilometer je dari KTM Batang Kali! Percuma MOT, legal fee SPA, dan stamp duty pinjaman. Isi borang kat bawah untuk semak kelayakan loan percuma!',
    'Unit terhad untuk Fasa 1 Ara Grove by Epicon! Harga SPA RM330,000, lepas rebat 10% jadi RM297,000 nett je. Isi borang kat bawah untuk dapatkan e-Brochure lengkap, Floor Plan, & semak kelayakan loan percuma (tak perlu komitmen)!'
  ];

function isInQuietHours(now = new Date()) {
  if (!quietHours || typeof quietHours.startHour !== 'number' || typeof quietHours.endHour !== 'number') {
    return false;
  }
  const h = now.getHours();
  if (quietHours.startHour < quietHours.endHour) {
    return h >= quietHours.startHour && h < quietHours.endHour;
  }
  return h >= quietHours.startHour || h < quietHours.endHour;
}

const scheduleWindows = Array.isArray(projectData.schedule_windows)
  ? projectData.schedule_windows
  : null;

function parseMinutes(hhmm) {
  if (typeof hhmm !== 'string') return null;
  if (hhmm === '24:00') return 24 * 60;
  const [h, m] = hhmm.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

function isWithinScheduleWindows(now = new Date()) {
  if (!scheduleWindows || scheduleWindows.length === 0) return true;
  const currentMins = now.getHours() * 60 + now.getMinutes();

  return scheduleWindows.some(win => {
    const startMins = parseMinutes(win?.start);
    const endMins = parseMinutes(win?.end);
    if (startMins === null || endMins === null) return false;
    if (startMins <= endMins) {
      return currentMins >= startMins && currentMins < endMins;
    }
    return currentMins >= startMins || currentMins < endMins;
  });
}

function safeUnlink(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // Ignore locked/in-use temp file cleanup errors
  }
}

async function playAudioFileWindows(filePath) {
  const fullPath = path.resolve(filePath).replace(/'/g, "''");
  const psScript = `
    $ErrorActionPreference = 'Stop'
    Add-Type -AssemblyName presentationCore
    $player = New-Object System.Windows.Media.MediaPlayer
    try {
      $player.Open([Uri]'${fullPath}')
      $timeout = 0
      while (-not $player.NaturalDuration.HasTimeSpan -and $timeout -lt 40) {
        Start-Sleep -Milliseconds 100
        $timeout++
      }
      $player.Play()
      if ($player.NaturalDuration.HasTimeSpan) {
        $ms = [int]$player.NaturalDuration.TimeSpan.TotalMilliseconds + 400
        if ($ms -gt ${maxAudioWaitMs}) { $ms = ${maxAudioWaitMs} }
        Start-Sleep -Milliseconds $ms
      } else {
        Start-Sleep -Seconds 6
      }
    } finally {
      try { $player.Stop() } catch {}
      try { $player.Close() } catch {}
    }
  `;

  await execFileAsync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', psScript],
    { timeout: maxAudioWaitMs + 10_000, windowsHide: true }
  );
}

function ensurePipMpvRunning() {
  if (!autoLaunchPip || process.platform !== 'win32' || !pipPipePath) return;
  if (!fs.existsSync(mpvExePath) || !fs.existsSync(pipAssetA)) {
    console.warn('⚠️ Skipping PIP mpv auto-launch: missing mpv.exe or Asset A');
    return;
  }

  const pipeName = pipPipePath.replace(/^\\\\[.?]\\pipe\\/, '');
  const args = [
    pipAssetA,
    '--loop-file=inf',
    `--title=${pipTitle}`,
    `--force-media-title=${pipTitle}`,
    `--geometry=${pipGeometry}`,
    '--keepaspect-window',
    '--no-border',
    '--force-window=yes',
    ...(pipMute ? ['--mute=yes'] : []),
    `--input-ipc-server=\\\\.\\pipe\\${pipeName}`
  ];

  pipMpvProcess = spawn(mpvExePath, args, {
    detached: false,
    stdio: 'ignore',
    windowsHide: false
  });

  pipMpvProcess.on('error', err => {
    console.warn('⚠️ PIP mpv auto-launch failed:', err.message);
  });
}

function scheduleReconnect(reason) {
  if (isShuttingDown || !tiktokUsername || reconnectTimer) return;

  const reasonStr = String(reason || '');
  const isRateLimit =
    reasonStr.includes('rate_limit_account_hour') ||
    reasonStr.includes('Rate Limited') ||
    reasonStr.toLowerCase().includes('too many connections');

  reconnectAttempt++;

  const delayMs = isRateLimit
    ? Math.min(30 * 60_000, 10 * 60_000 * reconnectAttempt) // 10m, 20m, 30m
    : Math.min(60_000, 3_000 * 2 ** Math.min(reconnectAttempt - 1, 4));

  const waitLabel = isRateLimit
    ? `${Math.round(delayMs / 60_000)}m (rate-limit backoff)`
    : `${Math.round(delayMs / 1000)}s`;

  console.warn(`🔌 TikTok disconnect (${reasonStr}). Reconnecting in ${waitLabel} (attempt #${reconnectAttempt})...`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectTikTok();
  }, delayMs);
}

function attachListeners(conn) {
  conn.on(WebcastEvent.CHAT, data => {
    const rawUser = data?.uniqueId || data?.user?.uniqueId || data?.user?.nickname || 'unknown';
    const rawComment = data?.comment ?? data?.text ?? data?.message ?? data?.common?.text ?? '';
    console.log('💬 [RAW CHAT]', { isStreamLive, rawUser, rawComment });
    if (!isStreamLive) return;

    const username =
      data?.uniqueId ||
      data?.user?.uniqueId ||
      data?.user?.nickname ||
      data?.common?.user?.uniqueId ||
      'viewer';

    const comment =
      data?.comment ??
      data?.text ??
      data?.message ??
      data?.content ??
      data?.common?.text ??
      '';

    if (!comment) return;

    const norm = String(comment).trim().toLowerCase().replace(/\s+/g, ' ');
    const now = Date.now();
    const prevTs = recentCommentMap.get(norm) || 0;
    if (now - prevTs < DEDUPE_WINDOW_MS) return;
    recentCommentMap.set(norm, now);
    if (recentCommentMap.size > 500) {
      for (const [k, ts] of recentCommentMap) {
        if (now - ts > DEDUPE_WINDOW_MS) recentCommentMap.delete(k);
      }
    }

    const accepted = questionQueue.enqueue(username, comment);
    if (accepted) {
      console.log(`📥 [QUEUED] @${username}: ${comment}`);
    } else {
      console.log(`🚫 [FILTERED/DROPPED] @${username}: "${comment}"`);
    }
  });

  conn.on('disconnected', () => {
    console.warn('🔌 TikTok Webcast disconnected (keeping queued questions).');
    if (isStreamLive) scheduleReconnect('disconnected');
  });

  conn.on('streamEnd', () => {
    const ageMs = Date.now() - connectedAt;
    if (ageMs < 30_000) {
      console.warn(`⚠️ Ignoring early streamEnd (${ageMs}ms after connect); keeping Q&A active.`);
      return;
    }
    isStreamLive = false;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    questionQueue.queue = []; // clear pending queue on confirmed stream end
    console.log('📴 TikTok Live ended (streamEnd). Pausing Q&A and pitches; checking again in 60s...');
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectTikTok();
    }, 60_000);
  });

  conn.on('error', err => {
    console.error('❌ TikTok socket error:', err?.message || err);
    if (isStreamLive) scheduleReconnect(err?.message || 'socket error');
  });
}

let connectedAt = 0;

function connectTikTok() {
  if (!tiktokUsername || isShuttingDown) return;

  if (tiktokConnection) {
    try {
      tiktokConnection.removeAllListeners?.();
      tiktokConnection.disconnect();
    } catch {
      // Ignore cleanup errors
    }
    tiktokConnection = null;
  }

  const eulerApiKey = process.env.EULERSTREAM_API_KEY || '';
  if (!eulerApiKey) {
    console.warn('⚠️ EULERSTREAM_API_KEY is empty in .env; live chat may hit rate limits or drop.');
  }

  const connOptions = {
    processInitialData: false,
    enableExtendedGiftInfo: false
  };
  tiktokConnection = new TikTokLiveConnection(tiktokUsername, connOptions);

  attachListeners(tiktokConnection);
  tiktokConnection.onAny?.((eventName) => {
    if (eventName !== 'roomUser') console.log('📡 [WEBCAST EVENT]', eventName);
  });

  tiktokConnection.connect()
    .then(state => {
      reconnectAttempt = 0;
      isStreamLive = true;
      connectedAt = Date.now();
      lastRoomId = state.roomId;
      console.log(`✅ Connected to TikTok Live (@${tiktokUsername}) | Project: ${projectData.project_name || configPath} | Room ID: ${state.roomId}`);
    })
    .catch(err => {
      isStreamLive = false;
      scheduleReconnect(err?.message || 'connect failed');
    });
}

if (tiktokUsername) {
  connectTikTok();
} else {
  console.log('ℹ️ TIKTOK_USERNAME not set — running queue/pitch loop without live chat connection.');
}

async function speakText(text) {
  console.log(`🔊 [AVATAR SPEAKING]: ${text}\n`);
  const resolvedAudioPath = path.resolve(audioFileName);
  safeUnlink(resolvedAudioPath);

  try {
    const audio = await generateElevenLabsAudio(text, audioFileName);
    if (!audio?.outputPath || !fs.existsSync(audio.outputPath) || audio.bytes === 0) {
      throw new Error('Empty or missing TTS output file');
    }
    console.log(`🎙️ Generated speech audio: ${audio.outputPath} (${audio.bytes} bytes)`);
    await playAudioFileWindows(audio.outputPath);
  } catch (err) {
    console.error('⚠️ TTS / Audio Playback Error (skipping stale audio):', err.message);
    safeUnlink(resolvedAudioPath);
  } finally {
    lastSpokeAt = Date.now();
  }
}

let mpvProcess = null;

function ensureMpvRunning() {
  if (!autoLaunchMpv || process.platform !== 'win32') return;
  if (!fs.existsSync(mpvExePath) || !fs.existsSync(mpvPlaylistPath)) {
    console.warn('⚠️ Skipping mpv auto-launch: missing mpv.exe or playlist.m3u');
    return;
  }

  const pipeName = mpvPipePath.replace(/^\\\\[.?]\\pipe\\/, '');
  const args = [
    `--playlist=${mpvPlaylistPath}`,
    '--loop-playlist=inf',
    `--title=${mpvTitle}`,
    `--force-media-title=${mpvTitle}`,
    `--geometry=${mpvGeometry}`,
    '--keepaspect-window',
    '--no-border',
    '--force-window=yes',
    `--input-ipc-server=\\\\.\\pipe\\${pipeName}`
  ];

  mpvProcess = spawn(mpvExePath, args, {
    detached: false,
    stdio: 'ignore',
    windowsHide: false
  });

  mpvProcess.on('error', err => {
    console.warn('⚠️ mpv auto-launch failed:', err.message);
  });
}

async function processQueueLoop() {
  if (isShuttingDown) return;

  const baseWindowOk = isWithinScheduleWindows() && !isInQuietHours();
  const canAnswer = (!tiktokUsername || isStreamLive) && baseWindowOk;
  const canPitch =
    !disablePeriodicPitches &&
    pitchIntervalMs > 0 &&
    PERIODIC_PITCHES.length > 0 &&
    (!tiktokUsername || (isStreamLive && !reconnectTimer)) &&
    baseWindowOk;

  if (!isSpeaking) {
    if (canAnswer) {
      const nextItem = questionQueue.dequeueNext();
      if (nextItem) {
        isSpeaking = true;
        try {
          console.log(`\n🎙️ Answering @${nextItem.username}: "${nextItem.comment}"`);
          const reply = await generateAvatarReply(nextItem.username, nextItem.comment);
          console.log(`🤖 AI Host (${reply.latencyMs}ms): ${reply.text}`);
          await withPausedMpv(async () => {
            await setPipMode('qa', { pipPipePath, assetAPath: pipAssetA, assetBPath: pipAssetB });
            try {
              await speakText(reply.text);
            } finally {
              await setPipMode('idle', { pipPipePath, assetAPath: pipAssetA, assetBPath: pipAssetB });
            }
          }, mpvPipePath);
        } catch (err) {
          console.error('⚠️ LLM / Reply Error:', err.message);
          lastSpokeAt = Date.now();
        } finally {
          isSpeaking = false;
        }
        setTimeout(processQueueLoop, 300);
        return;
      }
    }

    if (canPitch && Date.now() - lastSpokeAt >= pitchIntervalMs) {
      isSpeaking = true;
      try {
        const pitch = PERIODIC_PITCHES[pitchIndex % PERIODIC_PITCHES.length];
        pitchIndex++;
        console.log(`\n📢 [PERIODIC PITCH #${pitchIndex}]`);
        await speakText(pitch);
      } catch (err) {
        console.error('⚠️ Pitch Error:', err.message);
        lastSpokeAt = Date.now();
      } finally {
        isSpeaking = false;
      }
    }
  }

  setTimeout(processQueueLoop, 300);
}

process.on('unhandledRejection', err => {
  console.error('⚠️ Unhandled Promise Rejection:', err);
});

process.on('uncaughtException', err => {
  console.error('⚠️ Uncaught Exception:', err);
});

function shutdown(signal) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  console.log(`\n🛑 Received ${signal}, shutting down cleanly...`);
  if (reconnectTimer) clearTimeout(reconnectTimer);
  try {
    tiktokConnection?.disconnect();
    mpvProcess?.kill();
    pipMpvProcess?.kill();
  } catch {
    // Ignore
  }
  setTimeout(() => process.exit(0), 500);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

ensureMpvRunning();
ensurePipMpvRunning();
processQueueLoop();