import { TikTokLiveConnection, WebcastEvent } from 'tiktok-live-connector';
import dotenv from 'dotenv';
import { LiveQuestionQueue, generateAvatarReply } from './brain.js';
import { generateElevenLabsAudio } from './voice_avatar.js';

dotenv.config();

const tiktokUsername = process.env.TIKTOK_USERNAME;
const questionQueue = new LiveQuestionQueue();
let isSpeaking = false;
let lastSpokeAt = Date.now();
let pitchIndex = 0;

const PERIODIC_PITCHES = [
  "Hai semua yang baru masuk live! Rumah teres setingkat Freehold di Ara Grove Batang Kali, harga nett bermula RM297,000 selepas rebat 10%! Isi borang kat bawah untuk dapatkan e-Brochure lengkap, Floor Plan, & semak kelayakan loan percuma (tak perlu komitmen)!",
  "Nak cari rumah landed pertama di Selangor tanpa bayar maintenance fee bulanan? Ara Grove Batang Kali ni Individual Title dan siap fully extended! Tekan borang kat bawah sekarang untuk tengok floor plan penuh.",
  "Untuk yang ulang-alik kerja KL, Ara Grove ni cuma 1.7 kilometer je dari KTM Batang Kali! Percuma MOT, legal fee SPA, dan stamp duty pinjaman. Isi borang kat bawah untuk semak kelayakan loan percuma!",
  "Unit terhad untuk Fasa 1 Ara Grove by Epicon! Harga SPA RM330,000, lepas rebat 10% jadi RM297,000 nett je. Isi borang kat bawah untuk dapatkan e-Brochure lengkap, Floor Plan, & semak kelayakan loan percuma (tak perlu komitmen)!"
];

if (tiktokUsername) {
  const tiktokConnection = new TikTokLiveConnection(tiktokUsername, {
    processInitialData: false,
    enableExtendedGiftInfo: false
  });

  tiktokConnection.connect()
    .then(state => {
      console.log(`✅ Connected to TikTok Live (@${tiktokUsername}) | Room ID: ${state.roomId}`);
    })
    .catch(err => {
      console.error('❌ Failed to connect to TikTok Live (Make sure the account is currently LIVE):', err.message);
    });

  tiktokConnection.on(WebcastEvent.CHAT, data => {
    const accepted = questionQueue.enqueue(data.uniqueId, data.comment);
    if (accepted) {
      console.log(`📥 [QUEUED] @${data.uniqueId}: ${data.comment}`);
    }
  });
} else {
  console.log('ℹ️ TIKTOK_USERNAME not set in .env — running queue/pitch loop without live chat connection.');
}

async function speakText(text) {
  console.log(`🔊 [AVATAR SPEAKING]: ${text}\n`);
  try {
    const audio = await generateElevenLabsAudio(text, 'live_reply.mp3');
    console.log(`🎙️ Generated speech audio: ${audio.outputPath} (${audio.bytes} bytes)`);
  } catch (err) {
    console.error('⚠️ ElevenLabs TTS Error:', err.message);
  }

  const estimatedDurationMs = Math.max(3500, text.length * 65);
  await new Promise(res => setTimeout(res, estimatedDurationMs));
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