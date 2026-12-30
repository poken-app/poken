/**
 * Video materials: upload to Gemini's File API, wait for processing, then one generateContent call
 * for a transcription, a visual summary and key moments.
 */
import type { GoogleGenAI } from '@google/genai';
import { cutMark, waitForFileActive } from './materials-vision.js';

export interface VideoAnalysisResult {
  text: string;
  filename: string;
  cut?: string;
}

const FAST_MODEL = 'gemini-2.5-flash';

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
): Promise<VideoAnalysisResult> {
  const sizeMB = Math.round(buf.length / 1024 / 1024);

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

  try {
    console.log(`[Video] Waiting for File API processing...`);
    await waitForFileActive(ai, fileName, (elapsed, state) => {
      console.log(`[Video] Still processing... (${elapsed}s elapsed, state: ${state})`);
    });
    console.log(`[Video] File is ACTIVE and ready`);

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
      console.log(`[Video] Analysis complete: ${raw.length} chars`);
      // Kept whole: picking it apart by heading dropped chapter lines written a little differently.
      return { text: raw, filename, cut: cutMark(gen).trim() };
    } catch (e: any) {
      throw new Error(`Video analysis failed: ${e.message}`);
    }
  } finally {
    // Not awaited: the delete must never delay or replace the result. Google drops a missed file later.
    ai.files.delete({ name: fileName }).catch((e) => console.warn(`[Video] Could not delete ${fileName}: ${e.message}`));
  }
}

/** A VideoAnalysisResult as a markdown block for a Gemini system instruction. */
export function formatVideoForContext(result: VideoAnalysisResult): string {
  return [`## Video: ${result.filename}`, result.text, result.cut].filter(Boolean).join('\n\n');
}
