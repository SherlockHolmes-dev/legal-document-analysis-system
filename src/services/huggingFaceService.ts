// AI Service — Re-exports from Groq API (drop-in replacement)
// All existing imports from this file continue to work unchanged.
// PDF extraction stays local (uses pdfjs-dist, no AI API).

import { callGroq, callGroqStream, callGroqChunked, chunkText } from "./groqService";

// Re-export Groq functions under the old HuggingFace names
// so every file that imports from here works without changes.
export const callHuggingFace = callGroq;
export const callHuggingFaceStream = callGroqStream;
export const callHuggingFaceChunked = callGroqChunked;

// Re-export chunkText and buildHFPrompt for backward compat
export { chunkText };

export function buildHFPrompt(instruction: string, input: string): string {
  return `${instruction}\n\n${input}`;
}

/**
 * Extract text from a PDF File object using pdfjs-dist.
 */
export async function extractPdfText(file: File): Promise<string> {
  const pdfjsLib = await import("pdfjs-dist");

  // Use the bundled worker
  pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
    "pdfjs-dist/build/pdf.worker.mjs",
    import.meta.url
  ).toString();

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer }).promise;

  const pages: string[] = [];
  for (let i = 1; i <= pdf.numPages; i++) {
    const page = await pdf.getPage(i);
    const textContent = await page.getTextContent();
    const pageText = textContent.items
      .map((item: unknown) => {
        const textItem = item as { str?: string };
        return textItem.str || "";
      })
      .join(" ");
    pages.push(pageText);
  }

  return pages.join("\n\n");
}
