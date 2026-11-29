/* A resume, read in the browser: its text (for the AI to work from) and the file itself (to attach to
   applications). PDF (pdf.js, loaded when needed), Word .docx (mammoth), or plain text / Markdown. */

const MAX = 3 * 2 ** 20;
const toB64 = buf => { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };

async function pdfText(buf) {
  const pdfjs = await import('pdfjs-dist');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(buf.slice(0)) }).promise;
  const pages = [];
  for (let p = 1; p <= Math.min(doc.numPages, 12); p++) {
    const c = await (await doc.getPage(p)).getTextContent();
    // Lines: a new line where the text jumps down the page.
    let last = null, line = '';
    const lines = [];
    for (const it of c.items) { const y = Math.round(it.transform?.[5] ?? 0); if (last !== null && Math.abs(y - last) > 2) { lines.push(line.trim()); line = ''; } line += it.str + (it.hasEOL ? '\n' : ' '); last = y; }
    lines.push(line.trim());
    pages.push(lines.filter(Boolean).join('\n'));
  }
  return pages.join('\n\n');
}

export async function readResume(file) {
  if (!file) throw new Error('Pick your resume.');
  if (file.size > MAX) throw new Error('That file is over 3 MB. Save a smaller PDF.');
  const buf = await file.arrayBuffer(), name = file.name || 'resume', low = name.toLowerCase();
  let text;
  if (low.endsWith('.pdf') || file.type === 'application/pdf') text = await pdfText(buf).catch(() => { throw new Error('That PDF couldn’t be read. Is it a scanned image? Try the Word file or paste the text.'); });
  else if (low.endsWith('.docx')) { const m = await import('mammoth'); text = (await (m.default || m).extractRawText({ arrayBuffer: buf })).value; }
  else if (/\.(txt|md|markdown|rtf)$/.test(low) || (file.type || '').startsWith('text/')) text = new TextDecoder().decode(buf);
  else throw new Error('Use a PDF, a Word (.docx) or a text file.');
  text = String(text || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (text.length < 40) throw new Error('Hardly any text came out of that file (a scanned image?). Try another file or paste the text.');
  return { name, type: file.type || '', text, data: toB64(buf) };
}
