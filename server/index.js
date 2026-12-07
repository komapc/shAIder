'use strict';

// shAIder API on Google Cloud Run: POST /api/generate-shader.
// The static site (GitHub Pages) calls it cross-origin; CORS allows only the
// origins in ALLOWED_ORIGINS. Gemini runs keyless on Vertex AI as the
// service's own service account.

const express = require('express');
const { GoogleGenAI, ThinkingLevel } = require('@google/genai');
const { Firestore } = require('@google-cloud/firestore');
const { buildPrompts, extractShaderJson, validateRequest } = require('../api/shader-core');
const { enforceRateLimit, clientIp, RateLimitError, DEFAULT_LIMITS } = require('./rate-limit');

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://shader.lipu.dev')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const LIMITS = {
  perIpPerHour: Number(process.env.RATE_PER_IP_PER_HOUR) || DEFAULT_LIMITS.perIpPerHour,
  perDay: Number(process.env.RATE_PER_DAY) || DEFAULT_LIMITS.perDay,
};

const ai = new GoogleGenAI({
  vertexai: true,
  project: process.env.GOOGLE_CLOUD_PROJECT,
  location: process.env.GOOGLE_CLOUD_LOCATION || 'global',
});
const db = new Firestore();

async function generate(systemPrompt, userMessage) {
  const response = await ai.models.generateContent({
    model: MODEL,
    contents: [{ role: 'user', parts: [{ text: userMessage }] }],
    config: {
      systemInstruction: systemPrompt,
      responseMimeType: 'application/json',
      // Thinking tokens count against the output cap; keep it low and the cap
      // well above the ~4000 tokens a scene needs, so the JSON is never cut off.
      thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
      maxOutputTokens: 16384,
    },
  });
  const finish = response.candidates?.[0]?.finishReason;
  if (finish && finish !== 'STOP') console.warn('[API] finishReason:', finish, response.usageMetadata);
  return response.text || '';
}

const app = express();
app.disable('x-powered-by');

app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Vary', 'Origin');
    res.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Max-Age', '3600');
  }
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

// Not /healthz: Cloud Run reserves paths ending in z.
app.get('/health', (_req, res) => res.send('ok'));

app.post('/api/generate-shader', express.json({ limit: '256kb' }), async (req, res) => {
  const { error, value } = validateRequest(req.body);
  if (error || !value) return res.status(400).json({ message: error || 'Invalid request' });

  // Fail open if the limiter itself is unavailable; max instances caps the rest.
  try {
    await enforceRateLimit(db, clientIp(req.headers), LIMITS);
  } catch (err) {
    if (err instanceof RateLimitError) return res.status(429).json({ message: err.message });
    console.warn('[API] Rate limiter unavailable:', err instanceof Error ? err.message : err);
  }

  const { systemPrompt, userMessage } = buildPrompts(value);
  // The model occasionally returns JSON without both shaders; retry once.
  for (let attempt = 1; attempt <= 2; attempt++) {
    let raw;
    try {
      raw = await generate(systemPrompt, userMessage);
    } catch (err) {
      console.error('[API] Gemini call failed:', err);
      return res.status(503).json({ message: 'The AI service is temporarily unavailable. Please try again.' });
    }
    let shaderData;
    try {
      shaderData = extractShaderJson(raw);
    } catch (err) {
      console.warn(`[API] Attempt ${attempt}: unparseable response:`, err.message);
      continue;
    }
    if (typeof shaderData.vertexShader === 'string' && typeof shaderData.fragmentShader === 'string') {
      return res.json(shaderData);
    }
    console.warn(`[API] Attempt ${attempt}: response without both shaders, keys:`, Object.keys(shaderData).join(','));
  }
  return res.status(502).json({ message: 'The AI response did not contain both shaders. Please try again.' });
});

const port = Number(process.env.PORT) || 8080;
app.listen(port, () => console.log(`shAIder API listening on ${port}, model ${MODEL}`));
