import { LiveQuestionQueue, generateAvatarReply } from './brain.js';

const queue = new LiveQuestionQueue();

const sampleComments = [
  { user: 'amirul_94', text: 'hi' },
  { user: 'siti_aisyah', text: 'Berapa harga rumah ni? Ada rebat tak?' },
  { user: 'hafiz_kl', text: 'Gaji RM3,800 lepas tak loan untuk rumah ni?' },
  { user: 'lim_wei', text: 'Is this freehold or leasehold? Got monthly maintenance fee?' },
  { user: 'farah_nadia', text: 'Dekat dengan KTM ke? Berapa km?' }
];

for (const c of sampleComments) {
  const added = queue.enqueue(c.user, c.text);
  console.log(`${added ? '✅ Queued' : '🚫 Filtered'}: @${c.user} -> "${c.text}"`);
}

console.log('\n--- Running AI Responses ---');
let item;
while ((item = queue.dequeueNext())) {
  const res = await generateAvatarReply(item.username, item.comment);
  console.log(`\n👤 @${item.username}: ${item.comment}`);
  console.log(`🤖 AI (${res.latencyMs}ms): ${res.text}`);
}