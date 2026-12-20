function pdf(lines) { // minimal dependency-free PDF writer (Helvetica text)
  const esc = s => String(s).replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7e]/g, '?'), pages = [];
  for (let i = 0; i < lines.length; i += 46) pages.push(lines.slice(i, i + 46));
  const o = [null, '<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${pages.map((_, i) => (4 + i * 2) + ' 0 R').join(' ')}] /Count ${pages.length} >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  pages.forEach((pg, i) => { const s = 'BT /F1 10 Tf 14 TL 50 800 Td ' + pg.map(l => `(${esc(l)}) Tj T*`).join(' ') + ' ET';
    o[4 + i * 2] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ' + (5 + i * 2) + ' 0 R >>';
    o[5 + i * 2] = `<< /Length ${Buffer.byteLength(s)} >>\nstream\n${s}\nendstream`; });
  let out = '%PDF-1.4\n'; const off = [];
  for (let i = 1; i < o.length; i++) { off[i] = Buffer.byteLength(out); out += `${i} 0 obj\n${o[i]}\nendobj\n`; }
  const x = Buffer.byteLength(out);
  out += `xref\n0 ${o.length}\n0000000000 65535 f \n` + off.slice(1).map(v => String(v).padStart(10, '0') + ' 00000 n \n').join('') + `trailer\n<< /Size ${o.length} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF`;
  return Buffer.from(out);
}
module.exports = { pdf };
