// What a model is for: chat, code, pictures, video, sound, embeddings, or none of those.
//
// A provider's own model list often says it (what the model puts out, or its capabilities).
// That answer is used when there is one, so a model released tomorrow is sorted the day it
// appears. The model's name is only the fallback, for providers whose list gives nothing else.

export type ModelKind = 'chat' | 'coder' | 'image' | 'video' | 'audio' | 'embedding' | 'other';

export const MODEL_KIND_EMOJI: Record<ModelKind, string> = {
  chat: '🧠', coder: '👩‍💻', image: '🎨', video: '🎬', audio: '🎧', embedding: '📐', other: '🧩',
};

/** Text models are told apart by name only: no list says "this one is for code". */
function textKindFromName(lower: string): ModelKind {
  // Not for conversation: it classifies, filters or reads documents.
  if (/moderation|(^|[\/\-_.])(prompt-)?guard|safeguard|(^|[\/\-_.])ocr([\/\-_.]|$)/.test(lower)) return 'other';
  if (/coder|coding|codestral|codellama|codex|devstral|(^|[\/\-_.])code([\/\-_.]|$)/.test(lower)) return 'coder';
  return 'chat';
}

/**
 * The kind by name alone. `more` is the name the provider shows for the model, when it gives
 * one: Google's list calls nano-banana-pro-preview "Nano Banana Pro".
 */
export function kindFromName(modelId: string, more = ''): ModelKind {
  const lower = modelId.toLowerCase();
  const text = `${lower} ${more.toLowerCase()}`;
  // wan2.x names both image (wan2.7-image) and video (wan2.6-t2v) models
  if (/veo|sora|video|film|movie|(^|[\/\-_.:])kling|wan2(?![\w.-]*image)|motion|svd|(^|\/)gemini-omni/.test(text)) return 'video';
  if (/imagen|image|dall-e|flux|imagine|stable-diffusion|sdxl|pixart|photon|nano[- ]?banana/.test(text)) return 'image';
  if (/whisper|tts|audio|speech|transcri|voice|sonic|lyria|music/.test(text)) return 'audio';
  if (/embed|embedding|rerank/.test(text)) return 'embedding';
  return textKindFromName(lower);
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase()) : []);

/** From the list of things a model puts out ("text", "image", "video", "audio"…). */
function kindFromOutputs(outputs: string[], modelId: string): ModelKind | undefined {
  if (!outputs.length) return undefined;
  if (outputs.includes('video')) return 'video';
  if (outputs.includes('image')) return 'image';
  if (outputs.some((o) => /audio|speech|transcription|music/.test(o))) return 'audio';
  if (outputs.some((o) => /embed/.test(o))) return 'embedding';
  if (outputs.includes('text')) return textKindFromName(modelId.toLowerCase());
  return undefined;
}

/**
 * The kind a provider's own list entry states, or undefined when the entry does not say.
 * `entry` is one item of the list as the provider returned it.
 */
export function kindReported(provider: string, entry: any): ModelKind | undefined {
  if (!entry || typeof entry !== 'object') return undefined;
  const id = String(entry.id ?? entry.name ?? '').replace(/^models\//, '');
  try {
    if (provider === 'mistral') {
      const c = entry.capabilities;
      if (!c || typeof c !== 'object') return undefined;
      if (c.embedding) return 'embedding';
      // A chat model that also hears is still a chat model.
      if (c.completion_chat) return c.completion_fim ? 'coder' : textKindFromName(id.toLowerCase());
      if (c.audio_transcription || c.audio_transcription_realtime || c.audio_speech) return 'audio';
      if (c.completion_fim) return 'coder';
      return 'other';
    }
    if (provider === 'anthropic') return entry.type === 'model' || entry.id ? textKindFromName(id.toLowerCase()) : undefined;
    if (provider === 'google') {
      const methods = list(entry.supportedGenerationMethods);
      if (methods.some((m) => /embed/.test(m))) return 'embedding';
      if (methods.includes('generatevideos') || methods.includes('predictlongrunning')) return 'video';
      if (methods.includes('predict') && !methods.includes('generatecontent')) return 'image';
      // generateContent serves chat, picture, speech and music models alike: the list tells
      // them apart only by what it calls them.
      // The description is left out: a chat model's own says "understands images and video".
      return methods.length ? kindFromName(id, String(entry.displayName ?? '')) : undefined;
    }
    // OpenRouter, Groq, xAI, DeepSeek, Kimi: what the model puts out.
    // OpenRouter's own routers ("openrouter/auto") pick a model per request and list everything
    // any of them can put out: they are for conversation.
    if (provider === 'openrouter' && /^~?openrouter\//.test(id)) return textKindFromName(id.toLowerCase());
    const outputs = list(entry.architecture?.output_modalities ?? entry.output_modalities ?? entry.modalities?.output);
    return kindFromOutputs(outputs, id);
  } catch {
    return undefined;
  }
}

// What the lists said, kept from the last time each provider was asked.
const reported = new Map<string, ModelKind>();

/** Keeps what a provider's list says about each of its models. */
export function rememberKinds(provider: string, entries: unknown, idOf: (entry: any) => string = (e) => e?.id): void {
  if (!Array.isArray(entries)) return;
  for (const entry of entries) {
    const id = idOf(entry);
    if (typeof id !== 'string' || !id) continue;
    const kind = kindReported(provider, entry);
    if (kind) reported.set(`${provider}:${id}`, kind); else reported.delete(`${provider}:${id}`);
  }
}

/** The kind of a model: what its provider's list said, else what its name suggests. */
export function modelKind(modelId: string, provider = ''): { kind: ModelKind; from: 'provider' | 'name' } {
  const said = provider ? reported.get(`${provider}:${modelId}`) : undefined;
  return said ? { kind: said, from: 'provider' } : { kind: kindFromName(modelId), from: 'name' };
}
