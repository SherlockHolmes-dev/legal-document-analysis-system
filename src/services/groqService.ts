// AI Service — Groq API integration layer
// Model: llama-3.3-70b-versatile (128K context window)
// API: https://api.groq.com/openai/v1/chat/completions

const GROQ_MODEL = "llama-3.3-70b-versatile";
const GROQ_API_URL = "/api/groq/openai/v1/chat/completions";
const MAX_RETRIES = 3;
const INITIAL_RETRY_DELAY_MS = 1000;

function getGroqApiKey(): string {
  const key = import.meta.env.VITE_GROQ_API_KEY;
  if (!key) {
    throw new Error(
      'VITE_GROQ_API_KEY is not set in your .env file. Add: VITE_GROQ_API_KEY="gsk_..."'
    );
  }
  return key;
}


/**
 * Maximum characters of document text per chunk.
 * Groq's llama-3.3-70b-versatile supports 128K tokens (~500K chars),
 * but we keep chunks reasonable for quality and rate limits.
 */
const MAX_CHUNK_CHARS = 30000;

/**
 * Retry helper with exponential backoff.
 * Handles 429 (rate limit) and 503 (service unavailable).
 */
async function fetchWithRetry(
  url: string,
  init: RequestInit,
  retries = MAX_RETRIES
): Promise<Response> {
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(url, init);

    if ((res.status === 429 || res.status === 503) && attempt < retries) {
      let delayMs = INITIAL_RETRY_DELAY_MS * Math.pow(2, attempt);

      if (res.status === 429) {
        const retryAfter = res.headers.get("retry-after");
        if (retryAfter) {
          delayMs = parseInt(retryAfter, 10) * 1000;
        }
        console.warn(
          `Rate limited (429). Retry ${attempt + 1}/${retries} after ${delayMs}ms...`
        );
      } else {
        console.warn(
          `Service unavailable (503). Retry ${attempt + 1}/${retries} after ${delayMs}ms...`
        );
      }

      await new Promise((r) => setTimeout(r, delayMs));
      continue;
    }

    return res;
  }
  throw new Error("Max retries exceeded for Groq API request");
}

interface CallGroqOptions {
  maxTokens?: number;
  temperature?: number;
}

/**
 * Single-call to Groq Chat Completions API.
 * Uses the OpenAI-compatible chat format.
 */
export async function callGroq(
  systemPrompt: string,
  userMessage: string,
  options: CallGroqOptions = {}
): Promise<string> {
  const { maxTokens = 4096, temperature = 0.2 } = options;

  const res = await fetchWithRetry(GROQ_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getGroqApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
      max_tokens: maxTokens,
      temperature,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error("Groq API error:", res.status, errText);
    throw new Error(`AI service error: ${res.status} — ${errText}`);
  }

  const data = await res.json();

  // OpenAI-compatible response: { choices: [{ message: { content: "..." } }] }
  if (data.choices && data.choices.length > 0 && data.choices[0].message?.content) {
    return data.choices[0].message.content.trim();
  }

  console.warn("Unexpected Groq API response shape:", data);
  return typeof data === "string" ? data : JSON.stringify(data);
}

/**
 * Streaming-compatible call to Groq API.
 * Delivers the full response through onChunk callback for UI updates.
 */
export async function callGroqStream(
  systemPrompt: string,
  userMessage: string,
  onChunk: (chunk: string) => void,
  options: CallGroqOptions = {}
): Promise<string> {
  const { maxTokens = 4096, temperature = 0.2 } = options;

  const res = await fetchWithRetry(GROQ_API_URL, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${getGroqApiKey()}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: GROQ_MODEL,
      messages: [
        { role: "system", content: systemPrompt },
        { role: "user", content: userMessage },
      ],
      max_tokens: maxTokens,
      temperature,
      stream: true,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    console.error("Groq streaming error:", res.status, errText);
    throw new Error(`AI service error: ${res.status}`);
  }

  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error("No response body for streaming");
  }

  const decoder = new TextDecoder();
  let fullContent = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    const text = decoder.decode(value, { stream: true });
    const lines = text.split("\n").filter((line) => line.startsWith("data: "));

    for (const line of lines) {
      const data = line.slice(6); // Remove "data: "
      if (data === "[DONE]") continue;

      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          fullContent += delta;
          onChunk(delta);
        }
      } catch {
        // Skip malformed chunks
      }
    }
  }

  return fullContent;
}

/**
 * Split text into chunks of approximately `maxChars` characters,
 * breaking at sentence boundaries when possible.
 */
export function chunkText(text: string, maxChars: number = MAX_CHUNK_CHARS): string[] {
  if (!text || text.length <= maxChars) {
    return [text];
  }

  const chunks: string[] = [];
  let remaining = text;

  while (remaining.length > 0) {
    if (remaining.length <= maxChars) {
      chunks.push(remaining);
      break;
    }

    let breakPoint = maxChars;
    const slice = remaining.slice(0, maxChars);

    const sentenceEnd = slice.lastIndexOf(". ");
    const exclEnd = slice.lastIndexOf("! ");
    const questEnd = slice.lastIndexOf("? ");
    const bestEnd = Math.max(sentenceEnd, exclEnd, questEnd);

    if (bestEnd > maxChars * 0.3) {
      breakPoint = bestEnd + 2;
    } else {
      const lastSpace = slice.lastIndexOf(" ");
      if (lastSpace > maxChars * 0.3) {
        breakPoint = lastSpace + 1;
      }
    }

    chunks.push(remaining.slice(0, breakPoint).trim());
    remaining = remaining.slice(breakPoint).trim();
  }

  return chunks.filter((c) => c.length > 0);
}

/**
 * Chunk-aware Groq API call.
 * Splits the input text into chunks, processes each independently,
 * and merges the results.
 */
export async function callGroqChunked(
  systemPrompt: string,
  inputText: string,
  options: CallGroqOptions = {}
): Promise<string> {
  const chunks = chunkText(inputText, MAX_CHUNK_CHARS);

  if (chunks.length === 1) {
    return callGroq(systemPrompt, chunks[0], options);
  }

  const results: string[] = [];
  for (let i = 0; i < chunks.length; i++) {
    const chunkSystemPrompt = `${systemPrompt}\n\n(Processing chunk ${i + 1} of ${chunks.length})`;
    const result = await callGroq(chunkSystemPrompt, chunks[i], options);
    results.push(result);
  }

  return results.join("\n\n");
}
