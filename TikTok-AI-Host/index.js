import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { TikTokLiveConnection, WebcastEvent } from 'tiktok-live-connector';
import dotenv from 'dotenv';
import { LiveQuestionQueue, generateAvatarReply } from './brain.js';
import { generateElevenLabsAudio } from './voice_avatar.js';

dotenv.config({ quiet: true });

const execFileAsync = promisify(execFile);

// Allow CLI override for multi-account runs: `node index.js projects/johor_project.json`
const configPath = process.argv[2] || process.env.PROJECT_CONFIG || './projects/ara_grove.json';
const projectData = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

// Per-project overrides with fallback to .env
const tiktokUsername = projectData.tiktok_username || process.env.TIKTOK_USERNAME;
const audioFileName = `reply_${(tiktokUsername || 'default').replace(/[^a-z0-9]/gi, '_')}.mp3`;

const questionQueue = new LiveQuestionQueue();
let isSpeaking = false;
let lastSpokeAt = Date.now();
let pitchIndex = 0;

// Pull pitches from project JSON if defined, otherwise fallback to Ara Grove defaults
const PERIODIC_PITCHES = Array.isArray(projectData.periodic_pitches) && projectData.periodic_pitches.length > 0
  ? projectData.periodic_pitches
  : [
      "Hai semua yang baru masuk live! Rumah teres setingkat Freehold di Ara Grove Batang Kali, harga nett bermula RM297,000 selepas rebat 10%! Isi borang kat bawah untuk dapatkan e-Brochure lengkap, Floor Plan, & semak kelayakan loan percuma (tak perlu komitmen)!",
      "Nak cari rumah landed pertama di Selangor tanpa bayar maintenance fee bulanan? Ara Grove Batang Kali ni Individual Title dan siap fully extended! Tekan borang kat bawah sekarang untuk tengok floor plan penuh.",
      "Untuk yang ulang-alik kerja KL, Ara Grove ni cuma 1.7 kilometer je dari KTM Batang Kali! Percuma MOT, legal fee SPA, dan stamp duty pinjaman. Isi borang kat bawah untuk semak kelayakan loan percuma!",
      "Unit terhad untuk Fasa 1 Ara Grove by Epicon! Harga SPA RM330,000, lepas rebat 10% jadi RM297,000 nett je. Isi borang kat bawah untuk dapatkan e-Brochure lengkap, Floor Plan, & semak kelayakan loan percuma (tak perlu komitmen)!"
    ];

/**
 * Plays an MP3 file headlessly on Windows using .NET MediaPlayer
 * and waits until the audio finishes before resolving.
 */
async function playAudioFileWindows(filePath) {
  const fullPath = path.resolve(filePath).replace(/'/g, "''");
  const psScript = `
    Add-Type -AssemblyName presentationCore
    $player = New-Object System.Windows.Media.MediaPlayer
    $player.Open([Uri]'${fullPath}')
    $timeout = 0
    while (-not $player.NaturalDuration.HasTimeSpan -and $timeout -lt 30) {
      Start-Sleep -Milliseconds 100
      $timeout++
    }
    $player.Play()
    if ($player.NaturalDuration.HasTimeSpan) {
      $ms = [int]$player.NaturalDuration.TimeSpan.TotalMilliseconds + 300
      Start-Sleep -Milliseconds $ms
    } else {
      Start-Sleep -Seconds 5
    }
    $player.Stop()
    $player.Close()
  `;

  await execFileAsync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    psScript
  ]);
}

if (tiktokUsername) {
  const tiktokConnection = new TikTokLiveConnection(tiktokUsername, {
    processInitialData: false,
    enableExtendedGiftInfo: false
  });

  tiktokConnection.connect()
    .then(state => {
      console.log(`✅ Connected to TikTok Live (@${tiktokUsername}) | Project: ${projectData.project_name || configPath} | Room ID: ${state.roomId}`);
    })
    .catch(err => {
      console.error(`❌ Failed to connect to TikTok Live (@${tiktokUsername}):`, err.message);
    });

  tiktokConnection.on(WebcastEvent.CHAT, data => {
    const accepted = questionQueue.enqueue(data.uniqueId, data.comment);
    if (accepted) {
      console.log(`📥 [QUEUED] @${data.uniqueId}: ${data.comment}`);
    }
  });
} else {
  console.log('ℹ️ TIKTOK_USERNAME not set — running queue/pitch loop without live chat connection.');
}

async function speakText(text) {
  console.log(`🔊 [AVATAR SPEAKING]: ${text}\n`);
  try {
    const audio = await generateElevenLabsAudio(text, audioFileName);
    console.log(`🎙️ Generated speech audio: ${audio.outputPath} (${audio.bytes} bytes)`);
    await playAudioFileWindows(audio.outputPath);
  } catch (err) {
    console.error('⚠️ TTS / Audio Playback Error:', err.message);
    const fallbackMs = Math.max(3500, text.length * 65);
    await new Promise(res => setTimeout(res, fallbackMs));
  }
  lastSpokeAt = Date.now();
}

async function processQueueLoop() {
  if (!isSpeaking) {
    const nextItem = questionQueue.dequeueNext();

    if (nextItem) {
      isSpeaking = true;
      try {
        console.log(`\n🎙️ Answering @${nextItem.username}: "${nextItem.comment}"`);
        const reply = await generateAvatarReply(nextItem.username, nextItem.comment);
        console.log(`🤖 AI Host (${reply.latencyMs}ms): ${reply.text}`);
        await speakText(reply.text);
      } catch (err) {
        console.error('⚠️ LLM Error:', err.message);
      } finally {
        isSpeaking = false;
      }
    } else if (Date.now() - lastSpokeAt >= 240_000) {
      isSpeaking = true;
      try {
        const pitch = PERIODIC_PITCHES[pitchIndex % PERIODIC_PITCHES.length];
        pitchIndex++;
        console.log(`\n📢 [PERIODIC PITCH #${pitchIndex}]`);
        await speakText(pitch);
      } finally {
        isSpeaking = false;
      }
    }
  }
  setTimeout(processQueueLoop, 300);
}

processQueueLoop();