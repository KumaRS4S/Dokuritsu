import { getStore } from '@netlify/blobs';

// Modern Netlify function: Blobs is configured automatically. Scheduled via netlify.toml.
export default async () => {
const store = getStore('chat-logs');
const { blobs } = await store.list();

if (!blobs.length) {
console.log('No chat logs to summarize this run.');
return;
}

// Fetch in parallel: scheduled functions are cut off after 30 seconds
const entries = (await Promise.all(
blobs.map(b => store.get(b.key, { type: 'json' }).catch(() => null))
)).filter(Boolean);
entries.sort((a, b) => new Date(a.timestamp) - new Date(b.timestamp));

const transcript = entries
.map(e => `Q: ${e.question}\nA: ${e.reply}`)
.join('\n\n')
.slice(0, 100000);

const monthLabel = new Date().toISOString().slice(0, 7);
const summaryPrompt = `Below are ${entries.length} visitor conversations with the AI chat widget on a Japan driving-tour company's website. Summarize them for the business owner: recurring themes or questions, any notable or unusual requests, and anything suggesting a missed booking opportunity or a gap in the website's info. Keep it tight and skimmable, short sections, no fluff.\n\n${transcript}`;

let summaryText = '';
try {
const res = await fetch('https://api.anthropic.com/v1/messages', {
method: 'POST',
headers: {
'Content-Type': 'application/json',
'x-api-key': process.env.ANTHROPIC_API_KEY,
'anthropic-version': '2023-06-01'
},
body: JSON.stringify({
model: 'claude-sonnet-5-5',
max_tokens: 1500,
thinking: { type: 'between_tools' },
messages: [{ role: 'user', content: summaryPrompt }]
})
});
const data = await res.json();
summaryText = (data.content || []).map(b => b.text || '').join('');
} catch (err) {
console.log('summary generation failed:', err.message);
return;
}

if (!summaryText) {
console.log('Empty summary, skipping delivery and delete.');
return;
}

// Archive the summary permanently (small text, kept indefinitely)
const summaryStore = getStore('chat-summaries');
await summaryStore.setJSON(monthLabel, {
month: monthLabel,
conversationCount: entries.length,
summary: summaryText,
generatedAt: new Date().toISOString()
});

// Email it out via the site's existing Netlify Forms notification pipeline
try {
const siteUrl = process.env.URL || 'https://dokuritsutours.com';
await fetch(siteUrl + '/', {
method: 'POST',
headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
body: new URLSearchParams({
'form-name': 'chat-digest',
month: monthLabel,
summary: `${entries.length} conversations this period.\n\n${summaryText}`
}).toString()
});
} catch (err) {
console.log('digest form submit failed:', err.message);
}

// Auto-delete the raw entries now that they're summarized and archived
for (const b of blobs) {
await store.delete(b.key);
}

console.log(`Summarized and cleared ${entries.length} chat logs for ${monthLabel}.`);
return;
};
