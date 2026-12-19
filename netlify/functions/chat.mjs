// Website chat widget proxy (modern Netlify function API).
// Served at /.netlify/functions/chat. Netlify Blobs is configured automatically.
import { getStore } from '@netlify/blobs';

// Model and limits are pinned here, server-side, so visitors can't choose
// a different model or burn tokens through this proxy. When Anthropic retires
// a model, this is the only line to change.
const MODEL = 'claude-sonnet-5-5';
const MAX_TOKENS = 1500;

function buildRequest(rawBody) {
  const incoming = JSON.parse(rawBody || '{}');
  return {
    model: MODEL,
    max_tokens: MAX_TOKENS,
    thinking: { type: 'between_tools' }, // keep fast, no-thinking replies (Sonnet 5.5 thinks by default)
    system: typeof incoming.system === 'string' ? incoming.system : undefined,
    messages: trimHistory(incoming.messages)
  };
}

// Keep the last ~20 turns, and make sure the history starts on a user turn.
function trimHistory(msgs) {
  if (!Array.isArray(msgs)) return [];
  const recent = msgs.slice(-20);
  while (recent.length && recent[0].role !== 'user') recent.shift();
  return recent;
}

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  });

export default async (req) => {
  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 });
  }

  try {
    const anthropicRequest = buildRequest(await req.text());

    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(anthropicRequest)
    });

    const data = await response.json();
    if (!response.ok) console.log('Anthropic API error:', JSON.stringify(data));

    // Best-effort logging for the monthly chat summary. Never blocks the reply.
    try {
      const lastUser = [...anthropicRequest.messages].reverse().find(m => m.role === 'user');
      const reply = (data.content || []).map(b => b.text || '').join('');
      if (lastUser && reply) {
        const store = getStore('chat-logs');
        const key = `${new Date().toISOString()}-${Math.random().toString(36).slice(2, 8)}`;
        await store.setJSON(key, {
          timestamp: new Date().toISOString(),
          question: lastUser.content,
          reply
        });
      }
    } catch (logErr) {
      console.log('chat log write failed:', logErr.message);
    }

    return json(data, response.status);
  } catch (err) {
    return json({ error: err.message }, 500);
  }
};
