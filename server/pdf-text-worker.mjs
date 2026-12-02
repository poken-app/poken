// Reads one PDF on stdin and prints {"text", "pages"} as JSON on stdout, then exits.
// Spawned as a plain-node child by pdfTextLayer() in materials-extract.ts, which explains why.
import { PDFParse } from 'pdf-parse';

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const parser = new PDFParse({ data: new Uint8Array(Buffer.concat(chunks)) });
try {
  const r = await parser.getText();
  process.stdout.write(JSON.stringify({ text: r?.text ?? '', pages: r?.total ?? 0 }));
} finally {
  await parser.destroy().catch(() => {});
}
