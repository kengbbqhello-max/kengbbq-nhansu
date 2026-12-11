// Xuất phiếu lương ra ảnh PNG hoặc file PDF (vẽ bằng canvas, PDF = một trang chứa ảnh phiếu).
import { slipLines, bankLine, monthLabel, dmyFull, download } from '/core.js';

const loadImg = src => new Promise((ok, fail) => { const i = new Image(); i.onload = () => ok(i); i.onerror = fail; i.src = src; });

async function slipCanvas(p, shop) {
  await Promise.all(['400', '600', '800'].map(w => document.fonts.load(`${w} 16px "Plus Jakarta Sans"`)));
  const logo = await loadImg('/logo.png').catch(() => null), lines = slipLines(p), W = 800, S = 2, pad = 44, rowH = 42, bank = bankLine(p);
  const H = 150 + 130 + lines.length * rowH + (bank ? 130 : 40) + 70, c = document.createElement('canvas'); c.width = W * S; c.height = H * S;
  const g = c.getContext('2d'); g.scale(S, S); g.textBaseline = 'middle';
  const F = (w, s) => (g.font = `${w} ${s}px "Plus Jakarta Sans", "Segoe UI", sans-serif`);
  g.fillStyle = '#faf6f2'; g.fillRect(0, 0, W, H);
  const hg = g.createLinearGradient(0, 0, W, 150); hg.addColorStop(0, '#9a6a45'); hg.addColorStop(.5, '#6e5039'); hg.addColorStop(1, '#3b2d22'); g.fillStyle = hg; g.fillRect(0, 0, W, 130);
  if (logo) { g.save(); g.beginPath(); g.roundRect(pad, 27, 76, 76, 18); g.clip(); g.drawImage(logo, pad, 27, 76, 76); g.restore(); }
  g.fillStyle = '#fff'; F(800, 28); g.fillText(String(shop || 'KẺNG BBQ').toUpperCase(), pad + 96, 52);
  g.fillStyle = '#e8d5c4'; F(600, 17); g.fillText(`PHIẾU LƯƠNG ${monthLabel(p.month).toUpperCase()}`, pad + 96, 86);
  let y = 165; g.fillStyle = '#2a1f17'; F(800, 22); g.fillText(p.name, pad, y);
  g.fillStyle = '#84705f'; F(400, 15); g.fillText(`${p.position || 'Nhân viên'} · ${p.days} ngày công · ${p.hours} giờ`, pad, y + 30);
  y = 230;
  for (const l of lines) {
    const sum = l.cls?.includes('sum'), due = l.cls?.includes('due');
    if (l.cls === 'sec') { g.fillStyle = '#84705f'; F(800, 13); g.textAlign = 'left'; g.fillText(l.label.toUpperCase(), pad, y); y += rowH - 6; continue; }
    if (sum) { g.strokeStyle = '#e9dccf'; g.lineWidth = 2; g.beginPath(); g.moveTo(pad, y - rowH / 2 + 2); g.lineTo(W - pad, y - rowH / 2 + 2); g.stroke(); }
    g.fillStyle = due ? '#c46a28' : '#2a1f17'; F(sum || l.cls === 'sub' ? 800 : 400, sum ? 18 : 16); g.textAlign = 'left'; g.fillText(l.label, pad, y);
    g.fillStyle = due ? '#c46a28' : l.cls === 'plus' ? '#2f7a3f' : l.cls === 'minus' ? '#b4372b' : '#2a1f17'; F(sum ? 800 : 600, sum ? 18 : 16); g.textAlign = 'right'; g.fillText(l.value, W - pad, y);
    y += rowH;
  }
  g.textAlign = 'left';
  if (bank) {
    y += 8; g.fillStyle = '#f3ebe3'; g.beginPath(); g.roundRect(pad, y, W - pad * 2, 96, 16); g.fill();
    g.fillStyle = '#84705f'; F(600, 13); g.fillText('TÀI KHOẢN NHẬN LƯƠNG', pad + 22, y + 26);
    g.fillStyle = '#2a1f17'; F(800, 22); g.fillText(`${p.bank_name ? p.bank_name + '  ·  ' : ''}${p.bank_acc}`, pad + 22, y + 58);
    if (p.bank_holder) { g.fillStyle = '#84705f'; F(600, 14); g.fillText(p.bank_holder, pad + 22, y + 82); }
    y += 96;
  }
  g.fillStyle = '#84705f'; F(400, 13); g.fillText(`${p.locked_at ? 'Chốt lương ngày ' + dmyFull(new Date(new Date(p.locked_at).getTime() + 7 * 3600e3).toISOString().slice(0, 10)) : 'Số liệu tạm tính, chưa chốt'}`, pad, H - 34);
  return c;
}

// PDF tối giản: một trang, một ảnh JPEG. Chữ không bôi chọn được nhưng in và gửi đều đẹp.
function pdfFromJpeg(jpeg, w, h) {
  const pw = 595, ph = Math.round(595 * h / w), enc = new TextEncoder(), parts = [], offs = []; let len = 0;
  const push = b => { const u = typeof b === 'string' ? enc.encode(b) : b; parts.push(u); len += u.length; };
  const obj = (n, head, stream) => { offs[n] = len; push(`${n} 0 obj\n${head}\n`); if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); } push('endobj\n'); };
  push('%PDF-1.4\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>'); obj(2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  obj(3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`);
  obj(4, `<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>`, jpeg);
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`; obj(5, `<< /Length ${content.length} >>`, content);
  const xref = len; push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map(n => String(offs[n]).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  return new Blob(parts, { type: 'application/pdf' });
}

export async function exportSlip(p, shop, kind) {
  const c = await slipCanvas(p, shop), name = `phieu-luong_${p.month}_${p.name.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/gi, 'd').replace(/[^A-Za-z0-9]+/g, '-')}`;
  if (kind === 'png') return download(await new Promise(ok => c.toBlob(ok, 'image/png')), name + '.png');
  const bin = atob(c.toDataURL('image/jpeg', .92).split(',')[1]), jpeg = Uint8Array.from(bin, ch => ch.charCodeAt(0));
  download(pdfFromJpeg(jpeg, c.width, c.height), name + '.pdf');
}
