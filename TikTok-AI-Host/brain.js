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
  constructor() {
    this.queue = [];
    this.maxAgeMs = 45_000;
  }

  scoreMessage(text) {
    const clean = text.trim().toLowerCase();
    if (clean.length < 3 || /^(ha+|ok+|hi+|hello+|pm+|👍|❤️|🔥)+$/i.test(clean)) {
      return -1;
    }

    let score = 1;
    if (clean.includes('?')) score += 2;
    for (const kw of HIGH_INTENT_KEYWORDS) {
      if (clean.includes(kw)) score += 5;
    }
    return score;
  }

  enqueue(username, comment) {
    const score = this.scoreMessage(comment);
    if (score < 0) return false;

    this.queue.push({
      username,
      comment,
      score,
      timestamp: Date.now()
    });

    this.queue.sort((a, b) => b.score - a.score || a.timestamp - b.timestamp);

    if (this.queue.length > 25) {
      this.queue.pop();
    }
    return true;
  }

  dequeueNext() {
    const now = Date.now();
    this.queue = this.queue.filter(item => (now - item.timestamp) <= this.maxAgeMs);
    return this.queue.shift() || null;
  }
}

export async function generateAvatarReply(username, comment) {
  const start = Date.now();
  const response = await ai.models.generateContent({
    model: 'gemini-3.5-flash-lite',
    contents: `Viewer "${username}" asks in live chat: "${comment}"`,
    config: {
      systemInstruction: SYSTEM_PROMPT,
      temperature: 0.2,
      maxOutputTokens: 150
    }
  });

  const latencyMs = Date.now() - start;
  return {
    text: response.text.trim(),
    latencyMs
  };
}