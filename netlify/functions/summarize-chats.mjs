// Monthly chat digest (modern Netlify function API). Scheduled in netlify.toml.
// Always sends a notification: a summary, a "no conversations" note, or a failure notice.
import { getStore } from '@netlify/blobs';

// The run on the 1st reports on the month that just ended, e.g. "2026-12".
function previousMonthLabel(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return d.toISOString().slice(0, 7);
}

// Email via the site's Netlify Forms notification pipeline (hidden "chat-digest" form).
async function sendDigest(month, summary) {
  try {
    const siteUrl = process.env.URL || 'https://dokuritsutours.com';
    const res = await fetch(siteUrl + '/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'form-name': 'chat-digest', month, summary }).toString()
    });
    console.log(`digest form submit: HTTP ${res.status}`);
  } catch (err) {
    console.log('digest form submit failed:', err.message);
  }
}

export default async () => {
  const month = previousMonthLabel();
  const store = getStore('chat-logs');
  const { blobs } = await store.list();

  if (!blobs.length) {
    console.log('No chat logs this period; sending an empty digest.');
    await sendDigest(month, `No chat conversations were logged on the website for ${month}.`);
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

  const summaryPrompt = `Below are ${entries.length} visitor conversations with the AI chat widget on a Japan driving-tour company's website. Summarize them for the business owner: recurring themes or questions, any notable or unusual requests, and anything suggesting a missed booking opportunity or a gap in the website's info. Keep it tight and skimmable, short sections, no fluff.\n\n${transcript}`;

  let summaryText = '';
  let failure = '';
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
    if (!summaryText) failure = data.error ? `${data.error.type}: ${data.error.message}` : `empty reply (HTTP ${res.status})`;
  } catch (err) {
    failure = err.message;
  }

  if (!summaryText) {
    // Keep the logs so they roll into next month's digest, but still notify.
    console.log('summary generation failed:', failure);
    await sendDigest(month,
      `${entries.length} chat conversations were logged for ${month}, but the summary could not be generated (${failure}). ` +
      `The conversations have been kept and will be included in next month's digest.`);
    return;
  }

  // Archive the summary permanently (small text, kept indefinitely)
  await getStore('chat-summaries').setJSON(month, {
    month,
    conversationCount: entries.length,
    summary: summaryText,
    generatedAt: new Date().toISOString()
  });

  await sendDigest(month, `${entries.length} conversations this period.\n\n${summaryText}`);

  // Auto-delete the raw entries now that they're summarized and archived
  await Promise.all(blobs.map(b => store.delete(b.key)));

  console.log(`Summarized and cleared ${entries.length} chat logs for ${month}.`);
};
