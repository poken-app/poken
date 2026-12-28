/**
 * Gemini vision for PDFs and images: reads diagrams, charts, equations and layout, not just text.
 * PDFs with a usable text layer skip vision entirely (see readPdf).
 */
import type { GoogleGenAI } from '@google/genai';
import { pdfTextLayer } from './materials-extract.js';

export interface VisualElement {
  page?: number;
  label: string;
  type: 'figure' | 'chart' | 'table' | 'equation' | 'diagram' | 'photo' | 'other';
  description: string;
}

export interface VisionAnalysisResult {
  text: string;
  visualElements: VisualElement[];
  pageCount?: number;
  filename: string;
  type: 'pdf' | 'image' | 'text' | 'pptx';
}

type VisualType = VisualElement['type'];

const FAST_MODEL = 'gemini-2.5-flash';
// Extraction is transcription, not reasoning. Measured on an 8-page handout and a photo of a
// page: with thinking on, a photo took ~24 s and PDFs sometimes came back summarised to an
// eighth of their text; with it off, a photo takes ~12 s and PDFs come back whole every time.
const NO_THINKING = { thinkingConfig: { thinkingBudget: 0 } };
// Below this much embedded text per page a PDF is treated as scanned and sent to vision.
const MIN_TEXT_CHARS_PER_PAGE = 100;
const MAX_INLINE_PDF_BYTES = 20 * 1024 * 1024;
const MAX_IMAGE_BYTES = 50 * 1024 * 1024;
const FILE_POLL_INTERVAL_MS = 3_000;
const FILE_TIMEOUT_MS = 5 * 60 * 1000;

const PDF_ANALYSIS_PROMPT = `You are analyzing a teaching/study document. Provide a comprehensive analysis with TWO sections:

## TEXT CONTENT
Extract ALL text content from this document, preserving:
- Headings and section structure
- Bullet points and numbered lists
- Key terms, definitions, and formulas
- Any captions or labels

## VISUAL ELEMENTS
For EVERY figure, chart, diagram, table, equation, or image in the document, provide:
- **[Type] Label (Page N):** Detailed description

Types: Figure, Chart, Table, Equation, Diagram, Photo

For charts: describe axes, data trends, and key data points.
For diagrams: describe the relationships, flows, or structures shown.
For tables: describe column headers and summarize the data.
For equations: write out the equation in text form.

If there are no visual elements, write "No visual elements found."

Be thorough — a student should be able to understand and reference any visual element from your description alone.`;

const IMAGE_ANALYSIS_PROMPT = `Analyze this image comprehensively for a teaching context:

1. **Text Content:** Extract ALL readable text (printed, handwritten, labels, captions).
2. **Visual Description:** Describe what the image shows in detail.
3. **Educational Context:** If this is a chart, diagram, graph, table, or educational figure:
   - For charts/graphs: describe axes, data trends, key data points
   - For diagrams: describe relationships, flows, structures
   - For tables: describe columns and summarize data
   - For equations/formulas: write them out in text
   - For photos: describe the subject and any educational relevance

Format your response with clear section headers.`;

/**
 * Read a PDF: its own text layer when it has one, vision only when it doesn't.
 * Nearly every handout, exported deck and paper carries real text, and reading it locally takes
 * milliseconds and returns all of it. Vision has to re-type the whole document as model output
 * (~20 s for 8 pages), so it is kept for scanned and image-only PDFs, which have no text layer.
 * The trade: a text-layer PDF no longer gets its figures described.
 */
export async function readPdf(ai: GoogleGenAI, buf: Buffer, filename: string, alive: () => boolean = () => true): Promise<VisionAnalysisResult> {
  try {
    const { text, pages } = await pdfTextLayer(buf, alive);
    if (pages > 0 && text.replace(/\s/g, '').length / pages >= MIN_TEXT_CHARS_PER_PAGE) {
      return { text: text.trim(), visualElements: [], filename, type: 'pdf', pageCount: pages };
    }
  } catch (e: any) {
    if (!alive()) throw e; // nobody is waiting, so don't pay for vision
    console.warn('[Vision] PDF text layer unreadable, using vision:', e?.message);
  }
  return analyzePdfWithVision(ai, buf, filename);
}

async function analyzePdfWithVision(ai: GoogleGenAI, buf: Buffer, filename: string): Promise<VisionAnalysisResult> {
  let fileUri: string | undefined;
  // Past the inline request limit, go through the File API (falling back to inline if that fails).
  if (buf.length > MAX_INLINE_PDF_BYTES) {
    try {
      const uploaded = await ai.files.upload({
        file: new Blob([new Uint8Array(buf)], { type: 'application/pdf' }),
        config: { displayName: filename },
      });
      fileUri = uploaded.uri;
      await waitForFileActive(ai, uploaded.name!);
    } catch (e) {
      console.error('[Vision] File API upload failed, falling back to inline:', e);
    }
  }

  const filePart = fileUri
    ? { fileData: { fileUri, mimeType: 'application/pdf' } }
    : { inlineData: { mimeType: 'application/pdf', data: buf.toString('base64') } };

  try {
    const gen = await ai.models.generateContent({
      model: FAST_MODEL,
      contents: [{ role: 'user', parts: [filePart, { text: PDF_ANALYSIS_PROMPT }] }],
      config: NO_THINKING,
    });
    const raw = (gen.text || '').trim();
    const { text, visualElements } = parseVisionResponse(raw);
    return { text: text || raw, visualElements, filename, type: 'pdf' };
  } catch (e: any) {
    console.error('[Vision] PDF analysis failed:', e.message);
    return { text: '', visualElements: [], filename, type: 'pdf' };
  }
}

/** Full visual understanding of an image, not just OCR. */
export async function analyzeImageWithVision(
  ai: GoogleGenAI,
  buf: Buffer,
  mimeType: string,
  filename: string,
): Promise<VisionAnalysisResult> {
  const empty = (text: string): VisionAnalysisResult => ({ text, visualElements: [], filename, type: 'image' });
  if (buf.length > MAX_IMAGE_BYTES) return empty(`[Image too large: ${filename}]`);

  try {
    const gen = await ai.models.generateContent({
      model: FAST_MODEL,
      contents: [{
        role: 'user',
        parts: [
          { inlineData: { mimeType: mimeType || 'image/jpeg', data: buf.toString('base64') } },
          { text: IMAGE_ANALYSIS_PROMPT },
        ],
      }],
      config: NO_THINKING,
    });

    const raw = (gen.text || '').trim();
    if (!raw || raw === '[no text]') return empty(`[Image: ${filename} — no extractable content]`);

    const type = classify(raw.toLowerCase(), [
      ['chart', ['chart', 'graph']],
      ['diagram', ['diagram', 'flow']],
      ['table', ['table']],
      ['equation', ['equation', 'formula']],
      ['photo', ['photo']],
    ], 'figure');
    return { text: raw, visualElements: [{ label: filename, type, description: raw.slice(0, 500) }], filename, type: 'image' };
  } catch (e: any) {
    console.error('[Vision] Image analysis failed:', e.message);
    return empty(`[Could not analyze image: ${filename}]`);
  }
}

/** A VisionAnalysisResult as a markdown block for a Gemini system instruction. */
export function formatForContext(result: VisionAnalysisResult): string {
  const parts = [`## Document: ${result.filename}${result.pageCount ? ` (${result.pageCount} pages)` : ''}`];
  if (result.text.trim()) parts.push('### Content\n' + result.text.trim());
  if (result.visualElements.length) {
    const lines = result.visualElements.map(v =>
      `- **[${v.type.toUpperCase()}] ${v.label}${v.page ? ` (page ${v.page})` : ''}:** ${v.description}`);
    parts.push('### Visual Elements\n' + lines.join('\n'));
  }
  return parts.join('\n\n');
}

/**
 * Wait for a File API upload to become ACTIVE. Transient errors keep polling; a FAILED state or
 * the timeout throws. onWaiting fires at most every 10 s while it is still processing.
 */
export async function waitForFileActive(
  ai: GoogleGenAI,
  fileName: string,
  onWaiting?: (elapsedS: number, state: string | undefined) => void,
): Promise<void> {
  const start = Date.now();
  let lastReport = 0;
  while (Date.now() - start < FILE_TIMEOUT_MS) {
    try {
      const file = await ai.files.get({ name: fileName });
      if (file.state === 'ACTIVE') return;
      if (file.state === 'FAILED') throw new Error(`File processing failed: ${fileName}`);
      if (onWaiting && Date.now() - lastReport > 10_000) {
        onWaiting(Math.round((Date.now() - start) / 1000), file.state);
        lastReport = Date.now();
      }
    } catch (e: any) {
      if (e.message?.includes('failed')) throw e;
    }
    await new Promise(r => setTimeout(r, FILE_POLL_INTERVAL_MS));
  }
  throw new Error(`File processing timed out after ${FILE_TIMEOUT_MS / 1000}s: ${fileName}`);
}

function classify(s: string, rules: [VisualType, string[]][], fallback: VisualType): VisualType {
  return rules.find(([, words]) => words.some(w => s.includes(w)))?.[0] ?? fallback;
}

function parseVisionResponse(raw: string): { text: string; visualElements: VisualElement[] } {
  const textMatch = raw.match(/##\s*TEXT\s*CONTENT\s*\n([\s\S]*?)(?=##\s*VISUAL\s*ELEMENTS|$)/i);
  const visualMatch = raw.match(/##\s*VISUAL\s*ELEMENTS\s*\n([\s\S]*?)$/i);
  const visualElements: VisualElement[] = [];

  if (visualMatch) {
    // **[Type] Label (Page N):** Description
    const elementRegex = /\*\*\[(\w+)\]\s*([^(]+?)(?:\(Page\s*(\d+)\))?\s*:\*\*\s*(.+)/gi;
    for (const m of visualMatch[1].trim().matchAll(elementRegex)) {
      visualElements.push({
        page: m[3] ? parseInt(m[3], 10) : undefined,
        label: m[2].trim(),
        type: classify(m[1].toLowerCase(), [
          ['figure', ['figure']],
          ['chart', ['chart', 'graph']],
          ['table', ['table']],
          ['equation', ['equation', 'formula']],
          ['diagram', ['diagram']],
          ['photo', ['photo']],
        ], 'other'),
        description: m[4].trim(),
      });
    }
  }

  return { text: textMatch ? textMatch[1].trim() : raw, visualElements };
}
