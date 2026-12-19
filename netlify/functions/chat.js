const { getStore, connectLambda } = require('@netlify/blobs');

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

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') {
    return { statusCode: 405, body: 'Method not allowed' };
  }

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify(buildRequest(event.body))
    });

  const data = await response.json();
    console.log(JSON.stringify(data));

  // Best-effort logging for the monthly chat summary. Never blocks the reply.
  try {
    const reqBody = JSON.parse(event.body);
    const lastUser = [...(reqBody.messages || [])].reverse().find(m => m.role === 'user');
    const reply = (data.content || []).map(b => b.text || '').join('');
    if (lastUser && reply) {
      connectLambda(event); // required for Blobs in exports.handler-style functions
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

  return {
    statusCode: response.status,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data)
  };
  } catch (err) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: err.message })
    };
  }
};
