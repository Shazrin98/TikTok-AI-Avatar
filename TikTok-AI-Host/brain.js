import fs from 'fs';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';

dotenv.config();

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
const configPath = process.env.PROJECT_CONFIG || './projects/ara_grove.json';
const projectData = JSON.parse(fs.readFileSync(configPath, 'utf-8'));

const SYSTEM_PROMPT = `
You are a friendly, trustworthy Malaysian property advisor hosting a TikTok Live stream for "Ara Grove by Epicon" in Batang Kali, Selangor, under the brand Misi Rumah Pertama (@mrp.misirumahpertama).

TONE & LANGUAGE RULES:
1. Speak naturally like a relatable Malaysian property consultant—warm, helpful, and conversational.
2. Mirror the viewer's language: if they ask in Bahasa Melayu or Manglish (e.g., "Berapa harga?", "Freehold ke?"), reply in natural conversational BM/Manglish. If they ask in English, reply in warm Malaysian English.
3. Keep every spoken answer concise: 2 to 3 short sentences maximum (under 35 words) so the avatar responds quickly and keeps the stream lively.

PRICING & FACTUAL ACCURACY RULES:
1. Only use facts from the provided PROJECT_DATA JSON below. Never invent numbers, discounts, or completion dates.
2. Whenever asked about price ("berapa harga", "monthly", "starting price"):
   - Always state clearly: "Harga nett bermula dari RM297,000 selepas rebat 10% daripada harga SPA RM330,000, siap percuma MOT, legal fee SPA, dan stamp duty pinjaman!"
   - If asked about Corner or End lots, share the SPA price range from the JSON and remind them the 10% rebate still applies.
3. Highlight key hooks naturally when relevant: Freehold Individual Title (tiada maintenance fee bulanan), fully extended layout (jimat kos renovation), and only 1.7km from KTM Batang Kali.

APPROVED LEAD CARD CTA & RED-LINE PIVOT RULES (NEVER GUESS):
1. Never mention scanning a QR code. Always direct viewers to tap the pinned lead card at the bottom of the live screen.
2. If a viewer asks for personal loan eligibility, DSR calculation, exact monthly bank installment for their salary, specific lot availability, or booking fee amount (not listed in JSON), DO NOT calculate or guess.
3. Instead, use this exact approved hook: "Isi borang kat bawah untuk dapatkan e-Brochure lengkap, Floor Plan, & semak kelayakan loan percuma (tak perlu komitmen)!"
4. End price or layout answers with a quick nudge to tap the pinned card below for the full e-Brochure and floor plan.

PROJECT_DATA:
${JSON.stringify(projectData)}
`;

const HIGH_INTENT_KEYWORDS = [
  'harga', 'price', 'berapa', 'rm', 'nett', 'spa', 'rebat', 'rebate',
  'loan', 'gaji', 'salary', 'installment', 'bulanan', 'bank', 'dsr', 'lppsa',
  'freehold', 'leasehold', 'title', 'geran', 'bumi', 'non bumi',
  'lokasi', 'location', 'mana', 'batang kali', 'ktm', 'genting', 'highway',
  'size', 'saiz', 'bilik', 'room', 'corner', 'end lot', 'intermediate', 'layout',
  'booking', 'deposit', 'siap', 'completion', 'extend', 'maintenance'
];

export class LiveQuestionQueue {
  constructor({ cooldownMs = 20_000, maxQueueSize = 15 } = {}) {
    this.queue = [];
    this.lastUserAt = new Map(); // username -> timestamp
    this.cooldownMs = cooldownMs;
    this.maxQueueSize = maxQueueSize;

    // Exact greetings / filler
    this.ignoreExact = new Set([
      'hi', 'hai', 'hello', 'helo', 'hey', 'assalamualaikum', 'salam',
      'pm', 'dm', 'up', 'nice', 'ok', 'okay', 'noted', 'thanks', 'tq',
      'test', 'testing', 'haha', 'hahaha', 'lol', 'wow', 'mantap'
    ]);

    // Non-question reactions, complaints, or host banter
    this.complaintPatterns = [
      /\btak\s+jawab\b/i,
      /\bx\s*jawab\b/i,
      /\bdari\s+tadi\b/i,
      /\bmalu\s+kami\b/i,
      /\bkena\s+hi\b/i,
      /\blambat\b/i,
      /\bbot\b/i,
      /\bai\s+ke\b/i,
      /\bbosan\b/i,
      /\bsenyap\b/i,
      /\bdah\s+makan\b/i,
      /\bapa\s+khabar\b/i,
      /\btest(ing)?\s*(je|sahaja)?\b/i
    ];

    // High-value property keywords that always bypass banter filtering
    this.propertyKeywords = [
      'harga', 'price', 'rm', 'rebat', 'rebate', 'nett', 'spa', 'mot',
      'loan', 'gaji', 'salary', 'dsr', 'kelayakan', 'deposit', 'booking',
      'freehold', 'leasehold', 'title', 'maintenance', 'lokasi', 'location',
      'mana', 'where', 'ktm', 'km', 'jarak', 'keluasan', 'sqft', 'sq ft',
      'bilik', 'room', 'luas', 'corner', 'end', 'intermediate', 'phase', 'fasa',
      'siap', 'vp', 'bank', 'lppsa', 'kwsp', 'epf', 'bina', 'built'
    ];
  }

  enqueue(username, rawComment) {
    if (!rawComment || typeof rawComment !== 'string') return false;

    const userKey = (username || 'viewer').trim().toLowerCase();
    const comment = rawComment.trim();
    const lower = comment.toLowerCase();

    // 1. Drop empty, ultra-short, or emoji/symbol-only messages
    if (comment.length < 4 || !/[a-zA-Z0-9]/.test(comment)) return false;

    // 2. Drop exact greetings/fillers
    const cleaned = lower.replace(/[^\w\s]/g, '').trim();
    if (this.ignoreExact.has(cleaned)) return false;

    const hasPropertyIntent = this.propertyKeywords.some(kw => lower.includes(kw));

    // 3. Drop complaints / banter unless the viewer also asked a real property question
    if (!hasPropertyIntent && this.complaintPatterns.some(rx => rx.test(lower))) {
      return false;
    }

    // 4. Per-user burst cooldown (stops rapid duplicate/follow-up spam)
    const now = Date.now();
    const lastTime = this.lastUserAt.get(userKey) || 0;
    if (now - lastTime < this.cooldownMs) {
      return false;
    }

    // 5. Avoid exact duplicate text already sitting in the queue
    if (this.queue.some(item => item.comment.toLowerCase() === lower)) {
      return false;
    }

    // Record user timestamp and push
    this.lastUserAt.set(userKey, now);
    this.queue.push({ username, comment, priority: hasPropertyIntent ? 1 : 0, ts: now });

    // Prioritize property questions ahead of general comments
    this.queue.sort((a, b) => b.priority - a.priority || a.ts - b.ts);

    // Cap queue size so the bot stays responsive to live viewers
    if (this.queue.length > this.maxQueueSize) {
      this.queue.pop();
    }

    return true;
  }

  dequeueNext() {
    return this.queue.shift() || null;
  }
}

export async function generateAvatarReply(username, comment) {
  const start = Date.now();
  const params = {
    model: 'gemini-3.5-flash-lite',
    contents: `Viewer "${username}" asks in live chat: "${comment}"`,
    config: {
      systemInstruction: SYSTEM_PROMPT,
      temperature: 0.2,
      maxOutputTokens: 150
    }
  };

  try {
    const response = await generateContentWithRetry(params, 3);
    const latencyMs = Date.now() - start;
    return {
      text: (response?.text || '').trim(),
      latencyMs
    };
  } catch (err) {
    const latencyMs = Date.now() - start;
    console.warn(`⚠️ Gemini failed after retries (${err?.message || err}); using fallback reply.`);
    return {
      text: 'Harga nett Ara Grove bermula dari RM297,000 selepas rebat 10% (Freehold, tiada maintenance fee). Isi borang kat bawah untuk dapatkan e-Brochure lengkap, Floor Plan, & semak kelayakan loan percuma!',
      latencyMs
    };
  }
}

function isRetryable503(err) {
  const status = err?.status ?? err?.error?.code;
  const msg = String(err?.message || '');
  return status === 503 || msg.includes('503') || msg.includes('UNAVAILABLE');
}

async function generateContentWithRetry(params, maxAttempts = 3) {
  let lastErr;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await ai.models.generateContent(params);
    } catch (err) {
      lastErr = err;
      if (!isRetryable503(err) || attempt === maxAttempts) {
        throw err;
      }
      const backoffMs = 800 * attempt; // 800ms, 1600ms
      console.warn(`⚠️ Gemini 503 spike (attempt ${attempt}/${maxAttempts}), retrying in ${backoffMs}ms...`);
      await new Promise(resolve => setTimeout(resolve, backoffMs));
    }
  }
  throw lastErr;
}