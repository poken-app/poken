/**
 * Video materials: upload to Gemini's File API, wait for processing, then one generateContent call
 * for a transcription, a visual summary and key moments.
 */
import type { GoogleGenAI } from '@google/genai';
import { cutMark, waitForFileActive } from './materials-vision.js';

export interface KeyMoment {
  timestamp: string; // MM:SS
  description: string;
}

export interface VideoAnalysisResult {
  transcription: string;
  visualSummary: string;
  keyMoments: KeyMoment[];
  duration?: string;
  filename: string;
  cut?: string;
}

const FAST_MODEL = 'gemini-2.5-flash';
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

const SUPPORTED_VIDEO_MIMES = new Set([
  'video/mp4',
  'video/quicktime',
  'video/webm',
  'video/x-msvideo',
  'video/mpeg',
  'video/3gpp',
]);

export function isVideoMime(mime: string): boolean {
  return SUPPORTED_VIDEO_MIMES.has(mime.toLowerCase());
}

const VIDEO_ANALYSIS_PROMPT = `You are analyzing a teaching/educational video. Provide a comprehensive analysis with THREE sections:

## TRANSCRIPTION
Transcribe ALL spoken audio from the video accurately. Include speaker changes if multiple speakers are present. Use timestamps (MM:SS) at the start of each paragraph or speaker change.

## VISUAL SUMMARY
Describe the key visual content throughout the video:
- Slide changes or presentation transitions
- Whiteboard/blackboard writing or drawing
- Demonstrations or hands-on activities
- Charts, diagrams, or figures shown
- Any text displayed on screen

Use timestamps (MM:SS) for each visual element or transition.

## KEY MOMENTS
List the most important moments/topic transitions in the video:
- **MM:SS** — Brief description of what happens

This should serve as a chapter list / table of contents for the video.`;

export async function processVideoMaterial(
  ai: GoogleGenAI,
  buf: Buffer,
  filename: string,
  mime: string,
  onProgress?: (stage: string, detail?: string) => void,
): Promise<VideoAnalysisResult> {
  const sizeMB = Math.round(buf.length / 1024 / 1024);
  if (buf.length > MAX_VIDEO_BYTES) {
    throw new Error(`Video too large (${sizeMB}MB). Maximum is ${MAX_VIDEO_BYTES / 1024 / 1024}MB.`);
  }

  onProgress?.('uploading', 'Uploading video to AI...');
  console.log(`[Video] Uploading (${sizeMB}MB)...`);
  let fileUri: string;
  let fileName: string;
  try {
    const uploaded = await ai.files.upload({
      file: new Blob([new Uint8Array(buf)], { type: mime }),
      config: { displayName: filename },
    });
    fileUri = uploaded.uri!;
    fileName = uploaded.name!;
    console.log(`[Video] Uploaded: ${fileName}`);
  } catch (e: any) {
    throw new Error(`Failed to upload video: ${e.message}`);
  }

  onProgress?.('processing', 'Processing video...');
  console.log(`[Video] Waiting for File API processing...`);
  await waitForFileActive(ai, fileName, (elapsed, state) => {
    console.log(`[Video] Still processing... (${elapsed}s elapsed, state: ${state})`);
    onProgress?.('processing', `Processing video... (${elapsed}s)`);
  });
  console.log(`[Video] File is ACTIVE and ready`);

  onProgress?.('analyzing', 'Analyzing video content...');
  console.log(`[Video] Running analysis...`);
  try {
    const gen = await ai.models.generateContent({
      model: FAST_MODEL,
      contents: [{
        role: 'user',
        parts: [
          { fileData: { fileUri, mimeType: mime } },
          { text: VIDEO_ANALYSIS_PROMPT },
        ],
      }],
    });
    const raw = (gen.text || '').trim();
    // Blocked or empty: a result would be a bare heading, reported as a video that was read.
    if (!raw) throw new Error('no text came back');
    const result = parseVideoResponse(raw, filename);
    console.log(`[Video] Analysis complete: ${result.keyMoments.length} key moments found`);
    return { ...result, cut: cutMark(gen).trim() };
  } catch (e: any) {
    throw new Error(`Video analysis failed: ${e.message}`);
  }
}

/** A VideoAnalysisResult as a markdown block for a Gemini system instruction. */
export function formatVideoForContext(result: VideoAnalysisResult): string {
  const parts = [`## Video: ${result.filename}${result.duration ? ` (${result.duration})` : ''}`];
  if (result.transcription.trim()) parts.push('### Transcription\n' + result.transcription.trim());
  if (result.visualSummary.trim()) parts.push('### Visual Summary\n' + result.visualSummary.trim());
  if (result.keyMoments.length) {
    parts.push('### Key Moments\n' + result.keyMoments.map(m => `- **${m.timestamp}** — ${m.description}`).join('\n'));
  }
  if (result.cut) parts.push(result.cut);
  return parts.join('\n\n');
}

function parseVideoResponse(raw: string, filename: string): VideoAnalysisResult {
  let transcription = raw.match(/##\s*TRANSCRIPTION\s*\n([\s\S]*?)(?=##\s*VISUAL\s*SUMMARY|$)/i)?.[1].trim() ?? '';
  const visualSummary = raw.match(/##\s*VISUAL\s*SUMMARY\s*\n([\s\S]*?)(?=##\s*KEY\s*MOMENTS|$)/i)?.[1].trim() ?? '';
  const moments = raw.match(/##\s*KEY\s*MOMENTS\s*\n([\s\S]*?)$/i)?.[1] ?? '';
  const keyMoments = [...moments.matchAll(/\*\*(\d{1,2}:\d{2})\*\*\s*[—–-]\s*(.+)/g)]
    .map(m => ({ timestamp: m[1], description: m[2].trim() }));

  // Sections not found: keep the whole reply as the transcription.
  if (!transcription && !visualSummary) transcription = raw;
  return { transcription, visualSummary, keyMoments, filename };
}
