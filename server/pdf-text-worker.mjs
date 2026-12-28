// Reads one PDF on stdin and prints {"text", "pages"} as JSON on stdout, then exits.
// Spawned as a plain-node child by pdfTextLayer() in materials-extract.ts, which explains why.
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { PDFParse } from 'pdf-parse';

// The heap flag does not count the buffers pages unpack into, and a 2 KB PDF can unpack to gigabytes.
// Unpacking blocks this thread, so another one watches the memory and ends the process.
const MAX_RSS_MB = 250;
const watch = new Worker(`setInterval(() => { if (process.memoryUsage.rss() > ${MAX_RSS_MB} * 2 ** 20) process.kill(process.pid, 'SIGKILL'); }, 20)`, { eval: true });
await once(watch, 'online');
watch.unref(); // after the wait: with nothing else to do, the process would end during it

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const parser = new PDFParse({ data: new Uint8Array(Buffer.concat(chunks)) });
try {
  const r = await parser.getText({ pageJoiner: '' });
  // The server keeps 120,000 characters at most; the cap stops a hostile PDF from filling its memory.
  process.stdout.write(JSON.stringify({ text: (r?.text ?? '').slice(0, 2_000_000), pages: r?.total ?? 0 }));
} finally {
  await parser.destroy().catch(() => {});
}
