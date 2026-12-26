const test = require('node:test');
const assert = require('node:assert/strict');

process.env.GEMINI_API_KEY_1 = 'test-key';
const app = require('./server');

test('current questions request live search', () => {
  assert.equal(app.isCurrentWebQuestion('What is the exchange rate today?', false), true);
  assert.equal(app.isCurrentWebQuestion('Summarize my spending', false), false);
  assert.equal(app.isCurrentWebQuestion('Tell me about my budget', true), true);
});

test('prompt uses request time and supplied user context', () => {
  const prompt = app.buildPrompt('What did I spend?', { total: 42 }, '2026-12-26T00:00:00Z', false);
  assert.match(prompt, /2026-12-26T00:00:00Z/);
  assert.match(prompt, /"total":42/);
});

test('grounding sources are extracted and deduplicated', () => {
  const answer = app.extractAnswer({ candidates: [{
    content: { parts: [{ text: 'Current answer' }] },
    groundingMetadata: { groundingChunks: [
      { web: { uri: 'https://example.com/rate', title: 'Rate' } },
      { web: { uri: 'https://example.com/rate', title: 'Rate' } },
    ] },
  }] });
  assert.equal(answer.text, 'Current answer');
  assert.equal(answer.webGrounded, true);
  assert.equal(answer.sources.length, 1);
});

test('chat sends search tool only when current facts are required', async () => {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body));
    return { ok: true, json: async () => ({ candidates: [{
      content: { parts: [{ text: 'Verified answer' }] },
      groundingMetadata: { groundingChunks: [{ web: { uri: 'https://example.com', title: 'Source' } }] },
    }] }) };
  };
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/chat`;
    const post = (prompt) => originalFetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, financialContext: { balance: 100 } }),
    });
    const personal = await (await post('Summarize my balance')).json();
    const current = await (await post('What is the exchange rate today?')).json();
    assert.equal(personal.success, true);
    assert.equal(current.webGrounded, true);
    assert.equal(calls[0].tools, undefined);
    assert.deepEqual(calls[1].tools, [{ google_search: {} }]);
  } finally {
    global.fetch = originalFetch;
    server.close();
  }
});

test('failed live search returns an honest unverified answer', async () => {
  const originalFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 400 });
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once('listening', resolve));
    const response = await originalFetch(`http://127.0.0.1:${server.address().port}/api/chat`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'What is the exchange rate today?', financialContext: {} }),
    });
    const answer = await response.json();
    assert.equal(response.status, 200);
    assert.equal(answer.webGrounded, false);
    assert.deepEqual(answer.sources, []);
  } finally {
    global.fetch = originalFetch;
    server.close();
  }
});
