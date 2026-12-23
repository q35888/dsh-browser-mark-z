/**
 * 无 UI、无副作用的 guest 页面 DOM 探针。
 * 所有脚本通过 webview.executeJavaScript 只读执行，完全不向目标网页注入任何 UI 元素，
 * 从而天然免疫 <dialog>.showModal() Top Layer、::backdrop 虚化、inert、pointer-events: none 与焦点陷阱。
 */

const DEFAULT_PROBE_TIMEOUT_MS = 3000

const SHARED_DOM_HELPERS = `
  const MODAL_SELECTOR = [
    'dialog[open]',
    '[aria-modal="true"]',
    '[role="dialog"]',
    '[role="alertdialog"]',
    '.ant-modal',
    '.ant-drawer-content-wrapper',
    '.el-dialog',
    '.el-drawer',
    '.MuiDialog-paper',
    '[data-radix-popper-content-wrapper]',
    '[data-state="open"][role="dialog"]',
  ].join(',');

  function isMeaningful(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body' || tag === 'script' || tag === 'style' || tag === 'noscript') return false;
    const st = window.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 2 && r.height >= 2;
  }

  function isBackdropLike(el) {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    const vw = window.innerWidth || 1;
    const vh = window.innerHeight || 1;
    const coversMost = r.width >= vw * 0.9 && r.height >= vh * 0.9;
    if (!coversMost) return false;
    const txt = (el.innerText || '').trim();
    if (txt.length > 0) return false;
    const st = window.getComputedStyle(el);
    return st.position === 'fixed' || st.position === 'absolute';
  }

  function findModalAncestor(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      try {
        if (cur.matches && cur.matches(MODAL_SELECTOR)) return cur;
      } catch {}
      if (cur.parentElement) {
        cur = cur.parentElement;
      } else {
        const root = cur.getRootNode && cur.getRootNode();
        cur = root && root.host ? root.host : null;
      }
    }
    return null;
  }

  function extractModalLabel(modalEl) {
    if (!modalEl) return '';
    const aria = (modalEl.getAttribute('aria-label') || '').trim();
    if (aria) return aria.slice(0, 60);
    const labelledBy = (modalEl.getAttribute('aria-labelledby') || '').trim();
    if (labelledBy) {
      const ref = modalEl.ownerDocument && modalEl.ownerDocument.getElementById(labelledBy);
      if (ref && ref.textContent) return ref.textContent.trim().slice(0, 60);
    }
    const heading = modalEl.querySelector('h1, h2, h3, [class*="title"], [class*="header"]');
    if (heading && heading.textContent) return heading.textContent.trim().replace(/\\s+/g, ' ').slice(0, 60);
    return modalEl.tagName ? modalEl.tagName.toLowerCase() : 'dialog';
  }

  function cssEscape(value) {
    if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
    return String(value).replace(/([^a-zA-Z0-9_-])/g, '\\\\$1');
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    const doc = el.ownerDocument || document;
    if (el.id) {
      const byId = '#' + cssEscape(el.id);
      try {
        if (doc.querySelectorAll(byId).length === 1) return byId;
      } catch {}
    }
    const testId = el.getAttribute('data-testid') || el.getAttribute('data-test-id');
    if (testId) {
      const byTest = '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
      try {
        if (doc.querySelectorAll(byTest).length === 1) return byTest;
      } catch {}
    }
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 5) {
      const tag = cur.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      let seg = tag;
      if (cur.id) {
        seg = '#' + cssEscape(cur.id);
        parts.unshift(seg);
        break;
      }
      const cls = Array.from(cur.classList || [])
        .filter((c) => c && c.length <= 36 && !/^(hover|focus|active|is-|has-|js-)/.test(c))
        .slice(0, 2);
      if (cls.length > 0) {
        seg += '.' + cls.map(cssEscape).join('.');
      }
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = Array.from(parent.children).filter((s) => s.tagName === cur.tagName);
        if (sameTag.length > 1) {
          seg += ':nth-of-type(' + (sameTag.indexOf(cur) + 1) + ')';
        }
      }
      parts.unshift(seg);
      try {
        const candidate = parts.join(' > ');
        if (doc.querySelectorAll(candidate).length === 1) return candidate;
      } catch {}
      cur = parent;
      depth += 1;
    }
    return parts.join(' > ') || (el.tagName ? el.tagName.toLowerCase() : 'div');
  }

  function detectComponentName(el) {
    let cur = el;
    for (let i = 0; i < 6 && cur; i += 1) {
      try {
        const keys = Object.keys(cur);
        const fiberKey = keys.find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
        if (fiberKey) {
          let fiber = cur[fiberKey];
          for (let j = 0; j < 10 && fiber; j += 1) {
            const t = fiber.type;
            const name = typeof t === 'function' ? (t.displayName || t.name) : (t && typeof t === 'object' ? (t.displayName || t.render?.displayName || t.render?.name) : '');
            if (name && /^[A-Z]/.test(name) && name !== 'Fragment' && name !== 'Suspense') return name;
            fiber = fiber.return;
          }
        }
        const vue = cur.__vueParentComponent;
        if (vue && vue.type) {
          const name = vue.type.name || vue.type.__name;
          if (name) return name;
        }
      } catch {}
      cur = cur.parentElement;
    }
    return '';
  }

  function extractStyles(el) {
    try {
      const st = window.getComputedStyle(el);
      return {
        display: st.display,
        position: st.position,
        fontSize: st.fontSize,
        fontWeight: st.fontWeight,
        color: st.color,
        backgroundColor: st.backgroundColor,
        borderRadius: st.borderRadius,
        padding: st.padding,
        zIndex: st.zIndex !== 'auto' ? st.zIndex : '',
      };
    } catch {
      return {};
    }
  }

  function extractDomSnippet(el) {
    try {
      const clone = el.cloneNode(false);
      const html = clone.outerHTML || '';
      return html.replace(/\\s+/g, ' ').trim().slice(0, 260);
    } catch {
      return '';
    }
  }

  function toRect(r, offsetX = 0, offsetY = 0) {
    return {
      x: Math.round(r.left + offsetX),
      y: Math.round(r.top + offsetY),
      width: Math.max(1, Math.round(r.width)),
      height: Math.max(1, Math.round(r.height)),
    };
  }

  /**
   * 穿透 Shadow DOM 与同源 iframe，从 (x, y) 拾取最精准的元素（支持 <dialog>.showModal() Top Layer）。
   */
  function deepElementAt(rootDoc, x, y, offsetX = 0, offsetY = 0) {
    if (!rootDoc || typeof rootDoc.elementsFromPoint !== 'function') return null;
    const list = rootDoc.elementsFromPoint(x, y) || [];
    let picked = null;
    for (const candidate of list) {
      if (!isMeaningful(candidate)) continue;
      if (isBackdropLike(candidate)) continue;
      picked = candidate;
      break;
    }
    if (!picked) {
      picked = list.find((c) => c && c.nodeType === 1 && c.tagName.toLowerCase() !== 'html' && c.tagName.toLowerCase() !== 'body') || null;
    }
    if (!picked) return null;

    // 穿透 open Shadow DOM
    let current = picked;
    let guard = 0;
    while (current && current.shadowRoot && typeof current.shadowRoot.elementsFromPoint === 'function' && guard < 8) {
      guard += 1;
      const innerList = current.shadowRoot.elementsFromPoint(x, y) || [];
      const inner = innerList.find((c) => c !== current && isMeaningful(c) && !isBackdropLike(c));
      if (!inner) break;
      current = inner;
    }

    // 穿透同源 iframe
    if (current && current.tagName && current.tagName.toLowerCase() === 'iframe') {
      try {
        const frameDoc = current.contentDocument;
        if (frameDoc) {
          const fr = current.getBoundingClientRect();
          const nested = deepElementAt(frameDoc, x - fr.left, y - fr.top, offsetX + fr.left, offsetY + fr.top);
          if (nested) return nested;
        }
      } catch {}
    }

    return { el: current, offsetX, offsetY };
  }

  function serializeElement(el, offsetX = 0, offsetY = 0) {
    const r = el.getBoundingClientRect();
    const modalEl = findModalAncestor(el);
    const tag = (el.tagName || 'div').toLowerCase();
    const text = ((el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim()).slice(0, 180);
    const componentName = detectComponentName(el);
    const selector = buildSelector(el);
    const label = componentName ? (componentName + ' <' + tag + '>') : ('<' + tag + '>' + (el.id ? '#' + el.id : ''));
    return {
      tag,
      selector,
      label,
      text,
      componentName,
      role: (el.getAttribute('role') || '').trim(),
      ariaLabel: (el.getAttribute('aria-label') || '').trim(),
      inModal: Boolean(modalEl),
      modalLabel: modalEl ? extractModalLabel(modalEl) : '',
      rect: toRect(r, offsetX, offsetY),
      styles: extractStyles(el),
      domSnippet: extractDomSnippet(el),
    };
  }
`

export function buildProbeAtScript(x, y, ancestorDepth = 0) {
  return `(() => {
    try {
      ${SHARED_DOM_HELPERS}
      const hit = deepElementAt(document, ${Number(x)}, ${Number(y)}, 0, 0);
      if (!hit || !hit.el) return null;
      const startModal = findModalAncestor(hit.el);
      const chain = [hit.el];
      let cur = hit.el.parentElement;
      while (cur && cur.nodeType === 1) {
        const tag = cur.tagName.toLowerCase();
        if (tag === 'html' || tag === 'body') break;
        chain.push(cur);
        if (startModal && cur === startModal) break;
        cur = cur.parentElement;
      }
      const clampedDepth = Math.max(0, Math.min(${Math.max(0, Math.round(Number(ancestorDepth) || 0))}, chain.length - 1));
      const target = chain[clampedDepth];
      const info = serializeElement(target, hit.offsetX, hit.offsetY);
      return {
        ...info,
        ancestorDepth: clampedDepth,
        maxAncestorDepth: chain.length - 1,
        pageUrl: window.location.href,
        pageTitle: document.title || '',
        viewport: { width: window.innerWidth, height: window.innerHeight },
      };
    } catch {
      return null;
    }
  })()`
}

export function buildProbeRegionScript(rect) {
  const rx = Math.round(Number(rect.x) || 0)
  const ry = Math.round(Number(rect.y) || 0)
  const rw = Math.max(1, Math.round(Number(rect.width) || 1))
  const rh = Math.max(1, Math.round(Number(rect.height) || 1))

  return `(() => {
    try {
      ${SHARED_DOM_HELPERS}
      const box = { left: ${rx}, top: ${ry}, right: ${rx + rw}, bottom: ${ry + rh}, width: ${rw}, height: ${rh} };
      const cols = Math.max(3, Math.min(6, Math.ceil(box.width / 80)));
      const rows = Math.max(3, Math.min(6, Math.ceil(box.height / 70)));
      const seen = new Set();
      const hits = [];
      let detectedModal = null;

      for (let r = 0; r < rows; r += 1) {
        for (let c = 0; c < cols; c += 1) {
          const px = box.left + ((c + 0.5) / cols) * box.width;
          const py = box.top + ((r + 0.5) / rows) * box.height;
          const hit = deepElementAt(document, px, py, 0, 0);
          if (!hit || !hit.el || seen.has(hit.el)) continue;
          seen.add(hit.el);
          const elRect = hit.el.getBoundingClientRect();
          // 跳过远大于选框 6 倍的整页外壳容器，保留有意义的组件/文本块
          if (elRect.width * elRect.height > box.width * box.height * 6 && elRect.width > window.innerWidth * 0.8) {
            continue;
          }
          const modalEl = findModalAncestor(hit.el);
          if (modalEl && !detectedModal) detectedModal = modalEl;
          hits.push({
            tag: (hit.el.tagName || 'div').toLowerCase(),
            selector: buildSelector(hit.el),
            text: ((hit.el.innerText || hit.el.textContent || '').replace(/\\s+/g, ' ').trim()).slice(0, 100),
            role: (hit.el.getAttribute('role') || '').trim(),
            inModal: Boolean(modalEl),
            rect: toRect(elRect, hit.offsetX, hit.offsetY),
          });
          if (hits.length >= 10) break;
        }
        if (hits.length >= 10) break;
      }

      // 若框内有弹窗元素，优先排序到前面
      hits.sort((a, b) => Number(b.inModal) - Number(a.inModal));

      return {
        inModal: Boolean(detectedModal),
        modalLabel: detectedModal ? extractModalLabel(detectedModal) : '',
        includedElements: hits.slice(0, 8),
        pageUrl: window.location.href,
        pageTitle: document.title || '',
        viewport: { width: window.innerWidth, height: window.innerHeight },
      };
    } catch {
      return null;
    }
  })()`
}

export function buildBatchRectsScript(items) {
  const specs = items
    .filter((i) => i.kind === 'element' && i.selector)
    .map((i) => ({ id: i.id, selector: i.selector }))
  if (specs.length === 0) return null
  return `(() => {
    try {
      const specs = ${JSON.stringify(specs)};
      const out = {};
      for (const spec of specs) {
        try {
          const el = document.querySelector(spec.selector);
          if (!el) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 1 || r.height < 1) continue;
          out[spec.id] = {
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.max(1, Math.round(r.width)),
            height: Math.max(1, Math.round(r.height)),
          };
        } catch {}
      }
      return out;
    } catch {
      return {};
    }
  })()`
}

async function executeWebviewScript(frame, script, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS) {
  if (!frame || frame.isConnected === false || typeof frame.executeJavaScript !== 'function') return null
  const limit = Number(timeoutMs)
  let timer = null
  try {
    const execPromise = Promise.resolve().then(() => frame.executeJavaScript(script, false))
    if (!Number.isFinite(limit) || limit <= 0) return await execPromise
    return await Promise.race([
      execPromise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), limit)
      }),
    ])
  } catch {
    return null
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function probeElementAt(frame, x, y, ancestorDepth = 0, options = {}) {
  if (!frame || frame.isConnected === false) return null
  const script = buildProbeAtScript(x, y, ancestorDepth)
  if (typeof frame.executeJavaScript === 'function') {
    return executeWebviewScript(frame, script, options.timeoutMs)
  }
  // Web 模式同源 iframe 兜底
  try {
    const win = frame.contentWindow
    if (win && typeof win.eval === 'function') {
      return win.eval(script)
    }
  } catch {
    return null
  }
  return null
}

export async function probeElementsInRect(frame, rect, options = {}) {
  if (!frame || frame.isConnected === false || !rect) return null
  const script = buildProbeRegionScript(rect)
  if (typeof frame.executeJavaScript === 'function') {
    return executeWebviewScript(frame, script, options.timeoutMs)
  }
  try {
    const win = frame.contentWindow
    if (win && typeof win.eval === 'function') {
      return win.eval(script)
    }
  } catch {
    return null
  }
  return null
}

export async function probeBatchElementRects(frame, items, options = {}) {
  const script = buildBatchRectsScript(items)
  if (!frame || frame.isConnected === false || !script) return null
  if (typeof frame.executeJavaScript === 'function') {
    return executeWebviewScript(frame, script, options.timeoutMs)
  }
  return null
}

export function getFrameMeta(frame) {
  if (!frame) return { url: '', title: '' }
  let url = ''
  let title = ''
  try {
    if (typeof frame.getURL === 'function') url = String(frame.getURL() || '')
    else url = String(frame.getAttribute?.('src') || '')
  } catch {
    url = ''
  }
  try {
    if (typeof frame.getTitle === 'function') title = String(frame.getTitle() || '')
    else title = String(frame.getAttribute?.('aria-label') || '')
  } catch {
    title = ''
  }
  return { url, title }
}
