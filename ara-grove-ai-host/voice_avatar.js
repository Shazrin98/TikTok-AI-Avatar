import fs from 'fs';
import dotenv from 'dotenv';

dotenv.config();

const {
  ELEVENLABS_API_KEY,
  ELEVENLABS_VOICE_ID,
  HEYGEN_API_KEY,
  HEYGEN_AVATAR_ID
} = process.env;

export async function generateElevenLabsAudio(text, outputPath = 'test_voice.mp3') {
  if (!ELEVENLABS_API_KEY || !ELEVENLABS_VOICE_ID) {
    throw new Error('Missing ELEVENLABS_API_KEY or ELEVENLABS_VOICE_ID in .env');
  }

  const url = `https://api.elevenlabs.io/v1/text-to-speech/${ELEVENLABS_VOICE_ID}?output_format=mp3_44100_128`;
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': ELEVENLABS_API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      text,
      model_id: 'eleven_multilingual_v2',
      voice_settings: {
        stability: 0.5,
        similarity_boost: 0.75
      }
    })
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(`ElevenLabs TTS failed (${response.status}): ${errText}`);
  }

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  fs.writeFileSync(outputPath, buffer);
  return { outputPath, bytes: buffer.length };
}

export async function checkHeyGenApi() {
  if (!HEYGEN_API_KEY) {
    throw new Error('Missing HEYGEN_API_KEY in .env');
  }

  const headers = {
    'X-Api-Key': HEYGEN_API_KEY,
    'Content-Type': 'application/json'
  };

  const userRes = await fetch('https://api.heygen.com/v3/users/me', { headers });
  const userBody = await userRes.text();

  const looksRes = await fetch('https://api.heygen.com/v3/avatars/looks', { headers });
  const looksBody = await looksRes.text();

  let matchedLook = null;
  if (looksRes.ok && HEYGEN_AVATAR_ID) {
    try {
      const parsed = JSON.parse(looksBody);
      const list = Array.isArray(parsed?.data) ? parsed.data : [];
      matchedLook = list.find((item) => item?.id === HEYGEN_AVATAR_ID) || null;
    } catch {
      matchedLook = null;
    }
  }

  return {
    userStatus: userRes.status,
    userBody,
    looksStatus: looksRes.status,
    looksBody,
    configuredAvatarId: HEYGEN_AVATAR_ID || null,
    matchedLook
  };
}

export async function createTestVideo(scriptText, aspectRatio = '9:16') {
  if (!HEYGEN_API_KEY || !HEYGEN_AVATAR_ID) {
    throw new Error('Missing HEYGEN_API_KEY or HEYGEN_AVATAR_ID in .env');
  }

  const response = await fetch('https://api.heygen.com/v3/videos', {
    method: 'POST',
    headers: {
      'X-Api-Key': HEYGEN_API_KEY,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      type: 'avatar',
      avatar_id: HEYGEN_AVATAR_ID,
      title: 'Ara Grove Test Clip',
      aspect_ratio: aspectRatio,
      output_format: 'mp4',
      script: scriptText,
      engine: {
        type: 'heygen-avatar-6-turbo'
      }
    })
  });

  const bodyText = await response.text();
  return {
    status: response.status,
    ok: response.ok,
    body: bodyText
  };
}

const isDirectRun = process.argv[1] && process.argv[1].endsWith('voice_avatar.js');
if (isDirectRun) {
  (async () => {
    try {
      console.log('🔊 Testing ElevenLabs TTS...');
      const sampleText =
        'Hai semua! Rumah teres Freehold di Ara Grove Batang Kali, harga nett bermula RM297,000 selepas rebat 10%. Isi borang kat bawah untuk dapatkan e-Brochure lengkap, Floor Plan, & semak kelayakan loan percuma!';
      const audio = await generateElevenLabsAudio(sampleText, 'test_voice.mp3');
      console.log(`✅ Saved ${audio.outputPath} (${audio.bytes} bytes)`);
    } catch (err) {
      console.error('❌ ElevenLabs error:', err.message);
    }

    // try {
    //   console.log('\n🎬 Checking HeyGen API connection & avatar looks...');
    //   const heygen = await checkHeyGenApi();
    //   console.log(`User endpoint status: ${heygen.userStatus}`);
    //   console.log(`Looks endpoint status: ${heygen.looksStatus}`);
    //   console.log(`Configured HEYGEN_AVATAR_ID: ${heygen.configuredAvatarId}`);
    //   console.log(`Matched look for HEYGEN_AVATAR_ID:`, heygen.matchedLook);
    //   console.log(`Looks response: ${heygen.looksBody}`);
    // } catch (err) {
    //   console.error('❌ HeyGen error:', err.message);
    // }

    try {
      console.log('\n🎥 Testing HeyGen v3 video creation...');
      const video = await createTestVideo(
        'Hai semua! Ara Grove di Batang Kali bermula RM297,000 nett.',
        '9:16'
      );
      console.log(`Create video status: ${video.status}`);
      console.log(`Create video response: ${video.body}`);
    } catch (err) {
      console.error('❌ HeyGen video error:', err.message);
    }
  })();
}