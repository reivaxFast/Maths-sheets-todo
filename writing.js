// Writing space: a copy of a problem sheet with room to write under each question (or each part
// of a question), for doing the sheet on a tablet, e.g. in Notability. Turned on in Settings,
// on each device separately (the setting isn't synced).
//
// Where questions start is found from the sheet's text (pdf.js): lines beginning "1.", "Q2",
// "Question 3" and so on, in order, at the left margin, and parts "(a)", "(b)", … under them.
// Claude Haiku can find them instead (claude.js, findSplits), for sheets laid out in ways this
// misses; what it finds is saved on the task (task.splits) and used from then on.
//
// A split is { page, y }: the page (from 1) and how far down it the question or part starts, as
// a fraction of the page's height from the top. task.splits = { questions: [...], parts: [...],
// sheet } where `sheet` is the problem sheet's identity when they were found, so a replaced
// sheet doesn't use the old one's splits.

(function () {
  // The sheet's text as lines, in reading order: [{ page, top, bottom, x, text }], with top and
  // bottom as fractions of the page height from the top, and x as a fraction of its width
  async function sheetLines(pdf) {
    const lines = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const [x0, y0, x1, y1] = page.view;
      const width = x1 - x0;
      const height = y1 - y0;
      const content = await page.getTextContent();
      const rows = [];
      for (const item of content.items) {
        if (!item.str || !item.str.trim()) continue;
        const [, , , , x, y] = item.transform;
        const size = Math.abs(item.height || item.transform[3]) || 10;
        // Items on the same baseline (within a little) make one line
        let row = rows.find(r => Math.abs(r.y - y) < Math.max(2, size * 0.3));
        if (!row) rows.push(row = { y, size, items: [] });
        row.size = Math.max(row.size, size);
        row.items.push({ x, str: item.str });
      }
      for (const row of rows) {
        row.items.sort((a, b) => a.x - b.x);
        lines.push({
          page: n,
          top: Math.min(1, Math.max(0, 1 - (row.y - y0 + row.size) / height)),
          bottom: Math.min(1, Math.max(0, 1 - (row.y - y0 - row.size * 0.3) / height)),
          x: (row.items[0].x - x0) / width,
          text: row.items.map(i => i.str).join(' ').replace(/\s+/g, ' ').trim(),
        });
      }
      page.cleanup();
    }
    lines.sort((a, b) => a.page - b.page || a.top - b.top || a.x - b.x);
    return lines;
  }

  // How a question's number starts its line: "1.", "1)", "Q1", "Q.1", "Question 1", "1 " before
  // a capital or "(a)". A bare number needs more, as equations and page numbers start lines too.
  const QUESTION = /^(?:(?:Q|Question|Problem|Exercise)\s*\.?\s*(\d{1,2})\b|(\d{1,2})\s*[.)](?!\d)|(\d{1,2})\s+(?=[A-Z(]))/i;
  const LETTER_PART = /^\(?([a-h])\)\s*/;
  const ROMAN_PART = /^\(?(i{1,3}|iv|v|vi{0,3}|ix|x)\)\s*/;
  const ROMANS = ['i', 'ii', 'iii', 'iv', 'v', 'vi', 'vii', 'viii', 'ix', 'x'];

  // The questions and parts found in the lines: { questions: [split], parts: [split] }, or
  // null if there aren't at least two questions numbered 1, 2, … in order
  function findSplits(lines) {
    if (!lines.length) return null;
    // The left margin: where most lines start
    const starts = lines.map(l => Math.round(l.x * 100)).sort((a, b) => a - b);
    const margin = starts[Math.floor(starts.length * 0.1)] / 100;
    const nearMargin = l => l.x <= margin + 0.06;

    const questions = [];
    let next = 1;
    for (const line of lines) {
      const m = line.text.match(QUESTION);
      if (!m || !nearMargin(line)) continue;
      const n = Number(m[1] || m[2] || m[3]);
      if (n !== next) continue;
      questions.push({ ...line, n, rest: line.text.slice(m[0].length).trim() });
      next++;
    }
    if (questions.length < 2) return null;

    // Parts: (a), (b), … in order within each question, or (i), (ii), … where it has no letters
    const parts = [];
    const after = (a, b) => a.page > b.page || (a.page === b.page && a.top >= b.top - 0.002);
    questions.forEach((q, i) => {
      const end = questions[i + 1];
      const inside = lines.filter(l => after(l, q) && (!end || !after(l, end)));
      for (const [pattern, names] of [[LETTER_PART, 'abcdefgh'.split('')], [ROMAN_PART, ROMANS]]) {
        const found = [];
        for (const line of inside) {
          // The first part is often on the question's own line: "1. (a) Show that …"
          const text = line === q || (line.page === q.page && Math.abs(line.top - q.top) < 0.002) ? q.rest : line.text;
          const m = text.match(pattern);
          if (m && m[1].toLowerCase() === names[found.length]) found.push(line);
        }
        if (found.length >= 2) {
          // The first part starts where its question does
          parts.push(...found.map((l, j) => (j === 0 ? { page: q.page, y: q.top } : { page: l.page, y: l.top })));
          return;
        }
      }
      parts.push({ page: q.page, y: q.top });
    });

    return { questions: questions.map(q => ({ page: q.page, y: q.top })), parts };
  }

  // The lines handed to Claude to find the splits: one per line, "page|top|x|text"
  function describeLines(lines) {
    return lines.map(l => `${l.page}|${l.top.toFixed(3)}|${l.x.toFixed(2)}|${l.text.slice(0, 120)}`).join('\n');
  }

  // A small gap above each split, kept below the line before's descenders
  const ABOVE = 0.004;
  // Room kept above and below the text in each slice
  const MARGIN = 0.008;
  // Room above each piece at the top of its page (the first one keeps the sheet's own margin)
  const TOP = 0.03;
  // Page numbers and the like at the foot of a page, left out
  const isFooter = l => l.top > 0.9 && l.text.length <= 30;

  // Builds the copy with writing space. `splits` are where each piece starts (questions or
  // parts); everything before the first one (the title, instructions) goes with it. Each piece
  // starts a new page and is followed by at least `space` pages of blank paper (0.5, 1 or 2),
  // on pages the size of the sheet's. With the sheet's `lines` (sheetLines), each slice of a
  // page is cut down to its text, so a question running onto the next page doesn't bring the
  // page margins and number with it. Returns the PDF's bytes.
  async function writingPdf(PDFLib, bytes, splits, space, lines) {
    const { PDFDocument } = PDFLib;
    const source = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const out = await PDFDocument.create();
    const pages = source.getPages();
    const sorted = [...splits]
      .filter(s => s.page >= 1 && s.page <= pages.length)
      .sort((a, b) => a.page - b.page || a.y - b.y);
    // The pieces, as slices of pages: [{ page, from, to }] (fractions from the top)
    const cuts = sorted.slice(1).map(s => ({ page: s.page, y: Math.max(0, s.y - ABOVE) }));
    const pieces = [];
    let piece = [];
    let at = { page: 1, y: 0 };
    for (const cut of [...cuts, { page: pages.length, y: 1, last: true }]) {
      for (let p = at.page; p <= cut.page; p++) {
        const from = p === at.page ? at.y : 0;
        const to = p === cut.page ? cut.y : 1;
        const slice = trim({ page: p, from, to });
        if (slice) piece.push(slice);
      }
      if (piece.length) pieces.push(piece);
      piece = [];
      at = cut;
    }

    function trim(slice) {
      if (slice.to - slice.from <= 0.004) return null;
      if (!lines) return slice;
      const inside = lines.filter(l => l.page === slice.page && l.top >= slice.from - 0.002 && l.top < slice.to && !isFooter(l));
      if (!inside.length) return null;
      return {
        page: slice.page,
        // The first slice of a piece starts at its split; slices carrying on from the page
        // before start at their text
        from: slice.from === at.y && slice.page === at.page ? slice.from : Math.max(slice.from, Math.min(...inside.map(l => l.top)) - MARGIN),
        to: Math.min(slice.to, Math.max(...inside.map(l => l.bottom)) + MARGIN),
      };
    }

    const embedded = new Map();
    const embed = async (n, from, to) => {
      const page = pages[n - 1];
      const { x, y, width, height } = page.getMediaBox();
      const box = { left: x, right: x + width, bottom: y + height * (1 - to), top: y + height * (1 - from) };
      const key = `${n}:${from}:${to}`;
      if (!embedded.has(key)) embedded.set(key, await out.embedPage(page, box));
      return { embedded: embedded.get(key), width, height: height * (to - from) };
    };

    const { width: W, height: H } = pages[0].getSize();
    for (const slices of pieces) {
      let page = out.addPage([W, H]);
      // Where the next slice goes, down from the top
      let y = slices[0].page === 1 && slices[0].from === 0 ? H : H * (1 - TOP);
      for (const slice of slices) {
        const { embedded: e, width, height } = await embed(slice.page, slice.from, slice.to);
        const scale = Math.min(1, W / width);
        if (height * scale > y + 0.5) {
          page = out.addPage([W, H]);
          y = H * (1 - TOP);
        }
        page.drawPage(e, { x: 0, y: y - height * scale, width: width * scale, height: height * scale });
        y -= height * scale;
      }
      // Blank paper after it: what's left of this page, plus more pages until there's enough
      let blank = y / H;
      while (blank < space - 0.01) {
        out.addPage([W, H]);
        blank += 1;
      }
    }
    return out.save();
  }

  // Blank space taken out of a submission (e.g. handwritten in Notability): each page is drawn
  // small to find the rows with writing on them, and the bands of writing are packed onto A4-shaped
  // pages the width of the first, top to bottom. The writing itself is copied as it is (not as
  // pictures). Gaps up to about a line are kept, so lines of a working stay together.

  // Which rows of a page have writing: { ink (per row), rows, height (pt), width (pt) }
  async function inkRows(page) {
    const size = page.getViewport({ scale: 1 });
    const view = page.getViewport({ scale: Math.min(400 / size.width, 8000 / size.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(view.width);
    canvas.height = Math.ceil(view.height);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: view }).promise;
    const { data, width, height } = ctx.getImageData(0, 0, canvas.width, canvas.height);
    canvas.width = canvas.height = 0;
    // The paper's colour: the commonest one (it may be dark, or tinted)
    const counts = new Map();
    for (let i = 0; i < data.length; i += 16) {
      const c = ((data[i] >> 4) << 8) | ((data[i + 1] >> 4) << 4) | (data[i + 2] >> 4);
      counts.set(c, (counts.get(c) || 0) + 1);
    }
    const paper = [...counts].sort((a, b) => b[1] - a[1])[0][0];
    const pr = ((paper >> 8) << 4) + 8;
    const pg = (((paper >> 4) & 15) << 4) + 8;
    const pb = ((paper & 15) << 4) + 8;
    const ink = new Float32Array(height);
    for (let row = 0; row < height; row++) {
      let n = 0;
      for (let i = row * width * 4, end = i + width * 4; i < end; i += 4) {
        if (Math.abs(data[i] - pr) + Math.abs(data[i + 1] - pg) + Math.abs(data[i + 2] - pb) > 90) n++;
      }
      ink[row] = n;
    }
    // Ruled or squared paper: lines right across count as paper, and so does what every row has
    // (e.g. a margin line down the page)
    const usual = [...ink].sort((a, b) => a - b)[Math.floor(height * 0.2)];
    const rows = Uint8Array.from(ink, n => (n > usual + Math.max(2, width * 0.004) && n < width * 0.85 ? 1 : 0));
    return { ink, rows, height: size.height, width: size.width };
  }

  // Returns { bytes, before, after } (page counts), or null if there's little blank space to take out
  async function withoutBlankSpace(PDFLib, pdf, bytes) {
    const KEEP = 24; // Gaps up to this (pt, about a line) are kept as they are
    const PAD = 6; // Kept above and below each band of writing
    const GAP = 12; // Between bands, where blank space was taken out
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      if (page.rotate % 360) return null; // Turned pages aren't handled
      pages.push(await inkRows(page));
      page.cleanup();
    }
    // The bands of writing: [{ page, top, bottom }] in pt from the top
    const bands = [];
    let blankBefore = 0;
    pages.forEach((p, i) => {
      const pt = p.height / p.rows.length;
      let start = -1;
      let end = -1;
      const close = () => {
        if (start < 0) return;
        bands.push({ page: i + 1, top: Math.max(0, start * pt - PAD), bottom: Math.min(p.height, (end + 1) * pt + PAD) });
        start = -1;
      };
      for (let r = 0; r < p.rows.length; r++) {
        if (!p.rows[r]) continue;
        if (start >= 0 && (r - end - 1) * pt > KEEP) close();
        if (start < 0) start = r;
        end = r;
      }
      close();
      blankBefore += p.height;
    });
    if (!bands.length) return null;
    const kept = bands.reduce((sum, b) => sum + b.bottom - b.top, 0);
    if (kept > blankBefore * 0.85) return null; // Hardly any to take out

    const { PDFDocument } = PDFLib;
    const source = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const sourcePages = source.getPages();
    const out = await PDFDocument.create();
    const W = pages[0].width;
    const H = Math.round(W * Math.SQRT2);
    const MARGIN = H * 0.04;
    let page = null;
    let y = 0; // Where the next band goes, from the bottom
    const place = async (n, top, bottom) => {
      const src = sourcePages[n - 1];
      const { x, y: by, width, height } = src.getMediaBox();
      const scale = W / width;
      const h = (bottom - top) * scale;
      if (!page || y - h < MARGIN) {
        page = out.addPage([W, H]);
        y = H - MARGIN;
      } else {
        y -= GAP;
      }
      const e = await out.embedPage(src, { left: x, right: x + width, bottom: by + height - bottom, top: by + height - top });
      page.drawPage(e, { x: 0, y: y - h, width: W, height: h });
      y -= h;
    };
    const room = H - 2 * MARGIN;
    for (const band of bands) {
      const p = pages[band.page - 1];
      const scale = W / p.width;
      const pt = p.height / p.rows.length;
      let top = band.top;
      // Taller than a page: cut where there's least writing (the lowest such row), in the last
      // part that fits
      while ((band.bottom - top) * scale > room) {
        const limit = top + room / scale;
        let cut = limit;
        let least = Infinity;
        for (let r = Math.floor((top + (limit - top) * 0.7) / pt); r < Math.floor(limit / pt); r++) {
          if (p.ink[r] <= least) {
            least = p.ink[r];
            cut = r * pt;
          }
        }
        await place(band.page, top, cut);
        page = null; // The rest starts a new page
        top = cut;
      }
      await place(band.page, top, band.bottom);
    }
    return { bytes: await out.save(), before: pages.length, after: out.getPageCount() };
  }

  window.WritingSpace = { sheetLines, findSplits, describeLines, writingPdf, withoutBlankSpace };
})();
