'use strict';
// 公告單的文字編輯框：選字改大小、顏色，插入圖片。電腦與手機共用。
// 內容存成一段一段的資料（不是 HTML）：{ t: 文字, c: 顏色, s: 大小倍率 } 或 { img: 圖片編號, w: 寬度% }。
window.NoticeEditor = (() => {
  const isImage = run => run.img !== undefined;
  const sizeOf = run => (isImage(run) ? 1 : run.t.length);
  const lengthOf = runs => runs.reduce((sum, run) => sum + sizeOf(run), 0);
  const plain = runs => runs.map(run => run.t || '').join('');
  const same = (a, b) => !isImage(a) && !isImage(b) && a.c === b.c && a.s === b.s;
  function tidy(runs) {
    const out = [];
    for (const run of runs) {
      if (!isImage(run) && !run.t) continue;
      const last = out[out.length - 1];
      if (last && same(last, run)) last.t += run.t; else out.push({ ...run });
    }
    return out;
  }
  // 頭尾的空行不算內容。
  function trim(runs) {
    const out = runs.map(run => ({ ...run }));
    while (out.length && !isImage(out[out.length - 1])) { const last = out[out.length - 1]; last.t = last.t.trimEnd(); if (last.t) break; out.pop(); }
    while (out.length && !isImage(out[0])) { out[0].t = out[0].t.replace(/^\s*\n/, ''); if (out[0].t) break; out.shift(); }
    return tidy(out);
  }
  function cut(runs, from, to) {
    const out = []; let at = 0;
    for (const run of runs) {
      const size = sizeOf(run), start = Math.max(from - at, 0), end = Math.min(to - at, size);
      if (start < end) out.push(isImage(run) ? { ...run } : { ...run, t: run.t.slice(start, end) });
      at += size;
    }
    return out;
  }
  // 把資料畫成畫面元素。只用文字節點與圖片，不經過 HTML 字串。
  function render(target, runs, { image, fontSize }) {
    target.replaceChildren(...runs.map(run => {
      if (isImage(run)) return image(run);
      const span = document.createElement('span');
      span.dataset.run = '1';
      if (run.c) { span.dataset.c = run.c; span.style.color = run.c; }
      if (run.s) { span.dataset.s = run.s; span.style.fontSize = fontSize(run.s); }
      span.textContent = run.t;
      return span;
    }));
  }
  function read(root) {
    const out = [];
    const walk = (node, look) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) { const t = child.data.replace(/\r/g, '').replace(/\u00a0/g, ' '); if (t) out.push({ t, ...look }); }
        else if (child.nodeName === 'BR') out.push({ t: '\n', ...look });
        else if (child.nodeName === 'IMG') { if (child.dataset.img) out.push({ img: Number(child.dataset.img), w: Number(child.dataset.w) || 30 }); }
        else if (child.nodeType === 1) {
          const last = out[out.length - 1];
          if (/^(DIV|P)$/.test(child.nodeName) && last && !(last.t || '').endsWith('\n')) out.push({ t: '\n' });
          walk(child, child.dataset.run ? { ...(child.dataset.c && { c: child.dataset.c }), ...(child.dataset.s && { s: Number(child.dataset.s) }) } : look);
        }
      }
    };
    walk(root, {});
    return tidy(out);
  }

  function create(el, { imageSrc, onChange, onImage, onPasteImage }) {
    let selection = null, picked = -1, composing = false;
    const image = run => Object.assign(document.createElement('img'), { src: imageSrc(run.img) || '', alt: T('圖片'), draggable: false });
    const draw = runs => render(el, runs, { fontSize: s => `${Math.min(2.4, Math.max(0.7, s))}em`, image: run => { const img = image(run); img.dataset.img = run.img; img.dataset.w = run.w; img.style.width = `${run.w}%`; return img; } });
    const pickedImage = () => el.querySelectorAll('img')[picked] || null;
    const pick = index => { picked = index; el.querySelectorAll('img').forEach((img, i) => img.classList.toggle('picked', i === index)); const img = pickedImage(); if (!img) picked = -1; onImage(img ? Number(img.dataset.w) : null); };
    const offsetOf = (node, offset) => { const range = document.createRange(); range.setStart(el, 0); range.setEnd(node, offset); return lengthOf(read(range.cloneContents())); };
    const remember = () => {
      const now = getSelection();
      if (!now.rangeCount || !el.contains(now.anchorNode) || !el.contains(now.focusNode)) return;
      const range = now.getRangeAt(0);
      selection = [offsetOf(range.startContainer, range.startOffset), offsetOf(range.endContainer, range.endOffset)];
    };
    const place = target => {
      let at = 0;
      for (const [index, child] of [...el.childNodes].entries()) {
        const size = child.nodeName === 'IMG' ? 1 : child.textContent.length;
        if (target <= at + size && child.nodeName !== 'IMG') return [child.firstChild || child, target - at];
        if (target <= at) return [el, index];
        at += size;
      }
      return [el, el.childNodes.length];
    };
    // 重畫之後把選取範圍放回原位，才能連續按「大、大、紅色」。
    const restore = focus => {
      if (!selection || (!focus && document.activeElement !== el)) return;
      const range = document.createRange();
      range.setStart(...place(selection[0])); range.setEnd(...place(selection[1]));
      const now = getSelection(); now.removeAllRanges(); now.addRange(range);
    };
    const put = (runs, focus = false) => { draw(tidy(runs)); restore(focus); onChange(); };
    const replace = (from, to, runs) => { const all = read(el), size = lengthOf(all); return [...cut(all, 0, from), ...runs, ...cut(all, to, size)]; };
    const range = () => { const size = lengthOf(read(el)); return selection ? selection.map(value => Math.min(value, size)) : [size, size]; };

    document.addEventListener('selectionchange', () => { if (!composing) remember(); });
    el.addEventListener('compositionstart', () => { composing = true; });
    el.addEventListener('compositionend', () => { composing = false; changed(); });
    const changed = () => {
      if (composing) return;
      const runs = read(el);
      if (!runs.length || !plain(runs).trim() && !runs.some(isImage)) { if (!plain(runs).includes('\n')) el.replaceChildren(); }
      // 瀏覽器自己加的樣式不留，畫面才會跟印出來的一樣。
      else if (el.querySelector('*:not([data-run]):not(img):not(br)')) { remember(); draw(runs); restore(false); }
      if (picked >= 0 && !pickedImage()) pick(-1);
      onChange();
    };
    el.addEventListener('input', changed);
    el.addEventListener('paste', event => {
      event.preventDefault();
      const file = [...event.clipboardData.files].find(item => item.type.startsWith('image/'));
      if (file) { onPasteImage(file); return; }
      const t = event.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
      if (!t) return;
      remember();
      const [from, to] = range(), before = cut(read(el), 0, from).pop();
      const runs = replace(from, to, [{ ...(before && !isImage(before) ? before : {}), t }]);
      selection = [from + t.length, from + t.length];
      put(runs, true);
    });
    el.addEventListener('drop', event => event.preventDefault());
    el.addEventListener('click', event => { pick(event.target.nodeName === 'IMG' ? [...el.querySelectorAll('img')].indexOf(event.target) : -1); });

    return {
      get: () => trim(read(el)),
      set: runs => { selection = null; draw(runs); pick(-1); },
      hasSelection: () => { const [from, to] = range(); return from !== to && Boolean(plain(cut(read(el), from, to)).trim()); },
      // 只改選到的字；整篇的由呼叫的人處理。
      style: change => { const [from, to] = range(); put(replace(from, to, cut(read(el), from, to).map(run => (isImage(run) ? run : change({ ...run })))), true); },
      styleAll: change => put(read(el).map(run => (isImage(run) ? run : change({ ...run })))),
      insertImage(id, w) {
        const [, at] = range(), all = read(el), before = plain(cut(all, 0, at)), after = plain(cut(all, at, lengthOf(all)));
        const last = cut(all, 0, at).pop(), lead = last && (isImage(last) || !before.endsWith('\n')) ? [{ t: '\n' }] : [];
        const order = cut(all, 0, at).filter(isImage).length;
        const runs = replace(at, at, [...lead, { img: id, w }, ...(after && !after.startsWith('\n') ? [{ t: '\n' }] : [])]);
        selection = [at + lead.length + 1, at + lead.length + 1];
        put(runs); pick(order);
      },
      resizeImage(w) { const img = pickedImage(); if (!img) return; img.dataset.w = w; img.style.width = `${w}%`; onChange(); },
      removeImage() { const img = pickedImage(); if (!img) return; img.remove(); pick(-1); put(read(el)); },
    };
  }
  return { create, render, plain, trim, isImage };
})();
