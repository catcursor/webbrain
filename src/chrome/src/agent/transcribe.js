import { ownEndpoint } from '../providers/self-hosted.js';
// Only send audio to the endpoint explicitly saved in Providers → Speech.

import {
  normalizeOpenAICompatibleBaseUrl,
  openAiCompatiblePayloadError,
} from '../providers/provider-compatibility.js';
import { fetchWithFallback } from '../providers/fetch-with-fallback.js';

async function readTranscriptionOverride() {
  try {
    const api = (typeof chrome !== 'undefined' ? chrome : (typeof browser !== 'undefined' ? browser : null));
    if (!api?.storage?.local?.get) return null;
    const stored = await api.storage.local.get(['transcriptionModel']);
    const cfg = stored?.transcriptionModel;
    if (!cfg || typeof cfg !== 'object') return null;
    const baseUrl = (cfg.baseUrl || '').trim();
    const model = (cfg.model || '').trim();
    if (!baseUrl || !model) return null; // partial → not an override
    return {
      id: 'transcription-override',
      baseUrl: normalizeOpenAICompatibleBaseUrl(ownEndpoint(baseUrl)),
      apiKey: (cfg.apiKey || '').trim(),
      explicitModel: model,
    };
  } catch {
    return null;
  }
}

/**
 * Transcribe a webm/wav/mp3 blob.
 *
 * @param {Map|Object} providers Retained for caller compatibility. Chat providers are ignored.
 * @param {Blob} audioBlob
 * @param {object} opts
 * @param {string} [opts.filename='recording.webm']
 * @param {string} [opts.modelOverride]  — if you want to force a specific model.
 * @returns {Promise<{ok:true,text,providerId,model,latencyMs}|{ok:false,error}>}
 */
export async function transcribeAudio(providers, audioBlob, opts = {}) {
  if (!audioBlob || audioBlob.size === 0) {
    return { ok: false, error: 'Transcription: empty audio blob.' };
  }
  if (!String(audioBlob.type || '').startsWith('audio/')) return { ok: false, error: 'Video recordings are not uploaded for transcription. Record audio only.' };
  const picked = await readTranscriptionOverride();
  if (!picked) {
    return {
      ok: false,
      error: 'Configure your own transcription endpoint in Providers → Speech first.',
    };
  }

  const model = opts.modelOverride || picked.explicitModel;
  const filename = opts.filename || 'recording.webm';

  // Explicit overrides may be imported from an older version as a bare local
  // origin. Normalize immediately before dispatch so they cannot silently hit
  // a non-OpenAI root route.
  const baseUrl = normalizeOpenAICompatibleBaseUrl(picked.baseUrl);
  const url = `${baseUrl}/audio/transcriptions`;

  // Re-tag the blob as audio/webm before upload. The recorder produces a
  // single WebM container with video + audio tracks, so its native MIME
  // is video/webm. OpenAI's /v1/audio/transcriptions accepts the .webm
  // extension but rejects video MIMEs at the gateway with HTTP 415
  // ("Unsupported Media Type") — even though the bytes are otherwise
  // identical and the server would extract the audio track anyway. Groq
  // is lenient about this and accepts video/webm, but the right fix is
  // to send the audio MIME everywhere. We re-wrap rather than mutating
  // the original blob because Blob.type is read-only.
  const t0 = audioBlob.type || '';
  const uploadBlob = t0.startsWith('audio/')
    ? audioBlob
    : new Blob([audioBlob], { type: 'audio/webm' });

  const form = new FormData();
  form.append('file', uploadBlob, filename);
  form.append('model', model);
  form.append('response_format', 'verbose_json'); // gets segments + timestamps
  form.append('temperature', '0');

  const headers = {};
  if (picked.apiKey) headers['Authorization'] = `Bearer ${picked.apiKey}`;

  const start = Date.now();
  let res;
  try {
    res = await fetchWithFallback(url, { method: 'POST', headers, body: form, credentials: 'omit', redirect: 'error' });
  } catch (e) {
    return { ok: false, error: `Transcription network error: ${e.message || e}` };
  }
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 300); } catch {}

    // Some OpenAI-compatible chat servers (LM Studio < 0.3, llama.cpp
    // without a Whisper model loaded, certain Together/Fireworks configs)
    // return 415 with a body like
    //   {"error":"Unsupported Media Type. POST requests must use 'application/json'"}
    // when hit on /v1/audio/transcriptions. That message is the server
    // saying "I'm a chat-only API, I don't host an audio endpoint" — even
    // though the same /v1 base accepts chat completions. The raw HTTP
    // dump is useless to the user; translate it into something they can
    // act on. (OpenAI's own 415 — when the file MIME is wrong — looks
    // different and is fixed separately by the audio/webm re-wrap above.)
    const isChatOnlyEndpoint =
      res.status === 415 &&
      /application\/json|must.*use.*json/i.test(detail);
    if (isChatOnlyEndpoint) {
      return {
        ok: false,
        error: 'This server only accepts JSON. Configure an audio transcription endpoint in Providers → Speech.',
      };
    }

    return {
      ok: false,
      error: `Transcription ${picked.id} HTTP ${res.status}: ${detail || res.statusText}`,
    };
  }
  let body;
  try {
    body = await res.json();
  } catch (e) {
    return { ok: false, error: `Transcription: failed to parse response (${e.message}).` };
  }
  const payloadError = openAiCompatiblePayloadError(body);
  if (payloadError) {
    return { ok: false, error: `Transcription provider error: ${payloadError}` };
  }
  const text = (body.text || body.transcript || '').trim();
  if (!text) {
    return { ok: false, error: 'Transcription: provider returned no text.' };
  }
  return {
    ok: true,
    text,
    segments: Array.isArray(body.segments) ? body.segments : null,
    providerId: picked.id,
    model,
    latencyMs: Date.now() - start,
  };
}
