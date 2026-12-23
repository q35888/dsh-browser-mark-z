/**
 * 无 UI、无副作用的 guest 页面 DOM 探针。
 * 所有脚本通过 webview.executeJavaScript 只读执行，完全不向目标网页注入任何 UI 元素，
 * 从而天然免疫 <dialog>.showModal() Top Layer、::backdrop 虚化、inert、pointer-events: none 与焦点陷阱。
 */

const DEFAULT_PROBE_TIMEOUT_MS = 3000
const PROBE_GLOBAL_KEY = '__dshBrowserMarkProbeV2'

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

  const SEMANTIC_TAGS = new Set([
    'a', 'button', 'input', 'select', 'textarea', 'label',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'img', 'svg', 'video', 'canvas', 'table', 'form',
  ]);

  function isMeaningful(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body' || tag === 'script' || tag === 'style' || tag === 'noscript') return false;
    const win = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView : window;
    const st = win.getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 2 && r.height >= 2;
  }

  function isBackdropLike(el) {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    const win = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView : window;
    const vw = win.innerWidth || 1;
    const vh = win.innerHeight || 1;
    const coversMost = r.width >= vw * 0.9 && r.height >= vh * 0.9;
    if (!coversMost) return false;
    const txt = (el.innerText || '').trim();
    if (txt.length > 0) return false;
    const st = win.getComputedStyle(el);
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

  function buildLocalSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    const rootNode = (el.getRootNode && el.getRootNode()) || el.ownerDocument || document;
    const queryRoot = typeof rootNode.querySelectorAll === 'function' ? rootNode : (el.ownerDocument || document);
    if (el.id) {
      const byId = '#' + cssEscape(el.id);
      try {
        if (queryRoot.querySelectorAll(byId).length === 1) return byId;
      } catch {}
    }
    const testId = el.getAttribute('data-testid') || el.getAttribute('data-test-id');
    if (testId) {
      const byTest = '[data-testid="' + testId.replace(/"/g, '\\\\"') + '"]';
      try {
        if (queryRoot.querySelectorAll(byTest).length === 1) return byTest;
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
        if (queryRoot.querySelectorAll(candidate).length === 1) return candidate;
      } catch {}
      cur = parent;
      depth += 1;
    }
    return parts.join(' > ') || (el.tagName ? el.tagName.toLowerCase() : 'div');
  }

  function buildSelector(el, prefixParts = []) {
    const local = buildLocalSelector(el);
    if (!prefixParts || prefixParts.length === 0) return local;
    return [...prefixParts, local].join(' >>> ');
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
      const win = el.ownerDocument && el.ownerDocument.defaultView ? el.ownerDocument.defaultView : window;
      const st = win.getComputedStyle(el);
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
   * 穿透 Shadow DOM 与同源 iframe，从 (x, y) 拾取最精准的元素（支持 <dialog>.showModal() Top Layer），
   * 并记录跨 Shadow DOM / iframe 路径以便滚屏跟踪和 AI 定位。
   */
  function deepElementAt(rootDoc, x, y, offsetX = 0, offsetY = 0, prefixParts = []) {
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
    let nextPrefix = prefixParts;
    let guard = 0;
    while (current && current.shadowRoot && typeof current.shadowRoot.elementsFromPoint === 'function' && guard < 8) {
      guard += 1;
      const innerList = current.shadowRoot.elementsFromPoint(x, y) || [];
      const inner = innerList.find((c) => c !== current && isMeaningful(c) && !isBackdropLike(c));
      if (!inner) break;
      nextPrefix = [...nextPrefix, buildLocalSelector(current) + '::shadow'];
      current = inner;
    }

    // 穿透同源 iframe
    if (current && current.tagName && current.tagName.toLowerCase() === 'iframe') {
      try {
        const frameDoc = current.contentDocument;
        if (frameDoc) {
          const fr = current.getBoundingClientRect();
          const framePrefix = [...nextPrefix, buildLocalSelector(current)];
          const nested = deepElementAt(frameDoc, x - fr.left, y - fr.top, offsetX + fr.left, offsetY + fr.top, framePrefix);
          if (nested) return nested;
        }
      } catch {}
    }

    return { el: current, offsetX, offsetY, prefixParts: nextPrefix };
  }

  function serializeElement(el, offsetX = 0, offsetY = 0, prefixParts = []) {
    const r = el.getBoundingClientRect();
    const modalEl = findModalAncestor(el);
    const tag = (el.tagName || 'div').toLowerCase();
    const text = ((el.innerText || el.textContent || '').replace(/\\s+/g, ' ').trim()).slice(0, 180);
    const componentName = detectComponentName(el);
    const selector = buildSelector(el, prefixParts);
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

  function resolveDeepSelector(selector) {
    if (!selector || typeof selector !== 'string') return null;
    const parts = selector.split(' >>> ').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    let root = document;
    let offsetX = 0;
    let offsetY = 0;
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      const isShadow = part.endsWith('::shadow');
      const sel = isShadow ? part.slice(0, -8) : part;
      let found = null;
      try {
        found = root && typeof root.querySelector === 'function' ? root.querySelector(sel) : null;
      } catch {
        return null;
      }
      if (!found) return null;
      if (i === parts.length - 1) {
        return { el: found, offsetX, offsetY };
      }
      if (isShadow) {
        if (!found.shadowRoot) return null;
        root = found.shadowRoot;
      } else if (found.tagName && found.tagName.toLowerCase() === 'iframe') {
        try {
          if (!found.contentDocument) return null;
          const fr = found.getBoundingClientRect();
          offsetX += fr.left;
          offsetY += fr.top;
          root = found.contentDocument;
        } catch {
          return null;
        }
      } else if (found.shadowRoot) {
        root = found.shadowRoot;
      } else {
        return null;
      }
    }
    return null;
  }

  function probeAt(x, y, ancestorDepth = 0) {
    const hit = deepElementAt(document, Number(x), Number(y), 0, 0, []);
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
    const clampedDepth = Math.max(0, Math.min(Math.max(0, Math.round(Number(ancestorDepth) || 0)), chain.length - 1));
    const target = chain[clampedDepth];
    const info = serializeElement(target, hit.offsetX, hit.offsetY, hit.prefixParts);
    return {
      ...info,
      ancestorDepth: clampedDepth,
      maxAncestorDepth: chain.length - 1,
      pageUrl: window.location.href,
      pageTitle: document.title || '',
      scrollX: Math.round(window.scrollX || 0),
      scrollY: Math.round(window.scrollY || 0),
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  }

  function scoreRegionCandidate(entry, boxArea) {
    let score = 0;
    if (entry.inModal) score += 1000;
    if (SEMANTIC_TAGS.has(entry.tag) || entry.role) score += 120;
    if (entry.text && entry.text.length > 0) score += 80;
    const area = (entry.rect?.width || 1) * (entry.rect?.height || 1);
    const ratio = boxArea > 0 ? area / boxArea : 0;
    // 偏好大小适中、有实质信息量的组件块，避开过碎的装饰点或巨型壳容器
    if (ratio >= 0.02 && ratio <= 0.75) score += 60;
    else if (ratio < 0.005) score -= 40;
    return score;
  }

  function probeRegion(rx, ry, rw, rh) {
    const box = { left: rx, top: ry, right: rx + rw, bottom: ry + rh, width: rw, height: rh };
    const boxArea = Math.max(1, rw * rh);
    const cols = Math.max(3, Math.min(6, Math.ceil(box.width / 80)));
    const rows = Math.max(3, Math.min(6, Math.ceil(box.height / 70)));
    const seen = new Set();
    const hits = [];
    let detectedModal = null;

    // 扫完整个网格，不提前 break，避免顶部导航小元素抢光名额导致下半区失明
    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const px = box.left + ((c + 0.5) / cols) * box.width;
        const py = box.top + ((r + 0.5) / rows) * box.height;
        const hit = deepElementAt(document, px, py, 0, 0, []);
        if (!hit || !hit.el || seen.has(hit.el)) continue;
        seen.add(hit.el);
        const elRect = hit.el.getBoundingClientRect();
        if (elRect.width * elRect.height > boxArea * 6 && elRect.width > window.innerWidth * 0.8) {
          continue;
        }
        const modalEl = findModalAncestor(hit.el);
        if (modalEl && !detectedModal) detectedModal = modalEl;
        const entry = {
          tag: (hit.el.tagName || 'div').toLowerCase(),
          selector: buildSelector(hit.el, hit.prefixParts),
          text: ((hit.el.innerText || hit.el.textContent || '').replace(/\\s+/g, ' ').trim()).slice(0, 100),
          role: (hit.el.getAttribute('role') || '').trim(),
          inModal: Boolean(modalEl),
          rect: toRect(elRect, hit.offsetX, hit.offsetY),
        };
        entry._score = scoreRegionCandidate(entry, boxArea);
        hits.push(entry);
      }
    }

    hits.sort((a, b) => b._score - a._score);
    const includedElements = hits.slice(0, 12).map(({ _score, ...clean }) => clean);

    return {
      inModal: Boolean(detectedModal),
      modalLabel: detectedModal ? extractModalLabel(detectedModal) : '',
      includedElements,
      pageUrl: window.location.href,
      pageTitle: document.title || '',
      scrollX: Math.round(window.scrollX || 0),
      scrollY: Math.round(window.scrollY || 0),
      viewport: { width: window.innerWidth, height: window.innerHeight },
    };
  }

  function batchRects(specs) {
    const out = {};
    for (const spec of specs || []) {
      try {
        const found = resolveDeepSelector(spec.selector);
        if (!found || !found.el) continue;
        const r = found.el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        out[spec.id] = toRect(r, found.offsetX, found.offsetY);
      } catch {}
    }
    return out;
  }

  function scrollAt(x, y, dx, dy) {
    const hit = deepElementAt(document, Number(x), Number(y), 0, 0, []);
    let cur = hit && hit.el ? hit.el : null;
    while (cur && cur.nodeType === 1) {
      const tag = cur.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      const win = cur.ownerDocument && cur.ownerDocument.defaultView ? cur.ownerDocument.defaultView : window;
      const st = win.getComputedStyle(cur);
      const canY = Math.abs(dy) > 0 && /(auto|scroll|overlay)/.test(st.overflowY) && cur.scrollHeight > cur.clientHeight + 2;
      const canX = Math.abs(dx) > 0 && /(auto|scroll|overlay)/.test(st.overflowX) && cur.scrollWidth > cur.clientWidth + 2;
      if (canY || canX) {
        const beforeTop = cur.scrollTop;
        const beforeLeft = cur.scrollLeft;
        cur.scrollBy(dx, dy);
        if (cur.scrollTop !== beforeTop || cur.scrollLeft !== beforeLeft) {
          return true;
        }
      }
      if (cur.parentElement) {
        cur = cur.parentElement;
      } else {
        const root = cur.getRootNode && cur.getRootNode();
        cur = root && root.host ? root.host : null;
      }
    }
    window.scrollBy(dx, dy);
    return true;
  }
`

const INSTALL_HELPERS_SCRIPT = `(() => {
  if (!window.${PROBE_GLOBAL_KEY}) {
    ${SHARED_DOM_HELPERS}
    window.${PROBE_GLOBAL_KEY} = { probeAt, probeRegion, batchRects, scrollAt };
  }
  return true;
})()`

export function buildProbeAtScript(x, y, ancestorDepth = 0) {
  return `(() => {
    try {
      ${SHARED_DOM_HELPERS}
      return probeAt(${Number(x)}, ${Number(y)}, ${Math.max(0, Math.round(Number(ancestorDepth) || 0))});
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
      return probeRegion(${rx}, ${ry}, ${rw}, ${rh});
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
      ${SHARED_DOM_HELPERS}
      return batchRects(${JSON.stringify(specs)});
    } catch {
      return {};
    }
  })()`
}

export function getFrameZoomFactor(frame, hostViewport = null, guestViewport = null) {
  try {
    if (typeof frame?.getZoomFactor === 'function') {
      const z = Number(frame.getZoomFactor())
      if (Number.isFinite(z) && z > 0.1 && z < 10) return z
    }
  } catch {}
  if (hostViewport?.width > 0 && guestViewport?.width > 0) {
    const ratio = hostViewport.width / guestViewport.width
    if (Number.isFinite(ratio) && ratio > 0.1 && ratio < 10 && Math.abs(ratio - 1) > 0.02) {
      return ratio
    }
  }
  return 1
}

export function scaleRect(rect, factor) {
  if (!rect || !Number.isFinite(factor) || factor === 1) return rect
  return {
    x: Math.round(rect.x * factor),
    y: Math.round(rect.y * factor),
    width: Math.max(1, Math.round(rect.width * factor)),
    height: Math.max(1, Math.round(rect.height * factor)),
  }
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

async function runFastOrInstall(frame, callExpr, fallbackScript, timeoutMs) {
  if (typeof frame.executeJavaScript === 'function') {
    const fast = await executeWebviewScript(
      frame,
      `(() => { const p = window.${PROBE_GLOBAL_KEY}; return p ? { ok: true, value: p.${callExpr} } : { ok: false }; })()`,
      timeoutMs,
    )
    if (fast && fast.ok) return fast.value
    const installed = await executeWebviewScript(frame, INSTALL_HELPERS_SCRIPT, timeoutMs)
    if (installed) {
      const retry = await executeWebviewScript(
        frame,
        `(() => { const p = window.${PROBE_GLOBAL_KEY}; return p ? p.${callExpr} : null; })()`,
        timeoutMs,
      )
      if (retry !== undefined) return retry
    }
    return executeWebviewScript(frame, fallbackScript, timeoutMs)
  }
  // Web 模式同源 iframe 兜底
  try {
    const win = frame.contentWindow
    if (win && typeof win.eval === 'function') {
      return win.eval(fallbackScript)
    }
  } catch {
    return null
  }
  return null
}

function getHostViewportFromFrame(frame) {
  try {
    if (typeof frame?.getBoundingClientRect === 'function') {
      const r = frame.getBoundingClientRect()
      if (r && r.width > 0 && r.height > 0) return { width: r.width, height: r.height }
    }
  } catch {}
  return null
}

export async function probeElementAt(frame, x, y, ancestorDepth = 0, options = {}) {
  if (!frame || frame.isConnected === false) return null
  const hostVp = options.hostViewport || getHostViewportFromFrame(frame)
  const zoom = getFrameZoomFactor(frame)
  const gx = Math.round(Number(x) / zoom)
  const gy = Math.round(Number(y) / zoom)
  const depth = Math.max(0, Math.round(Number(ancestorDepth) || 0))
  const result = await runFastOrInstall(
    frame,
    `probeAt(${gx}, ${gy}, ${depth})`,
    buildProbeAtScript(gx, gy, depth),
    options.timeoutMs,
  )
  if (!result) return null
  const actualZoom = getFrameZoomFactor(frame, hostVp, result.viewport)
  if (actualZoom !== 1 && result.rect) {
    return {
      ...result,
      rect: scaleRect(result.rect, actualZoom),
      zoomFactor: actualZoom,
    }
  }
  return { ...result, zoomFactor: actualZoom }
}

export async function probeElementsInRect(frame, rect, options = {}) {
  if (!frame || frame.isConnected === false || !rect) return null
  const hostVp = options.hostViewport || getHostViewportFromFrame(frame)
  const zoom = getFrameZoomFactor(frame)
  const gRect = zoom !== 1
    ? {
        x: Math.round(rect.x / zoom),
        y: Math.round(rect.y / zoom),
        width: Math.max(1, Math.round(rect.width / zoom)),
        height: Math.max(1, Math.round(rect.height / zoom)),
      }
    : rect
  const result = await runFastOrInstall(
    frame,
    `probeRegion(${gRect.x}, ${gRect.y}, ${gRect.width}, ${gRect.height})`,
    buildProbeRegionScript(gRect),
    options.timeoutMs,
  )
  if (!result) return null
  const actualZoom = getFrameZoomFactor(frame, hostVp, result.viewport)
  if (actualZoom !== 1 && Array.isArray(result.includedElements)) {
    return {
      ...result,
      includedElements: result.includedElements.map((el) => ({
        ...el,
        rect: scaleRect(el.rect, actualZoom),
      })),
      zoomFactor: actualZoom,
    }
  }
  return { ...result, zoomFactor: actualZoom }
}

export async function probeBatchElementRects(frame, items, options = {}) {
  const specs = (items || [])
    .filter((i) => i.kind === 'element' && i.selector)
    .map((i) => ({ id: i.id, selector: i.selector }))
  if (!frame || frame.isConnected === false || specs.length === 0) return null
  const zoom = getFrameZoomFactor(frame)
  const result = await runFastOrInstall(
    frame,
    `batchRects(${JSON.stringify(specs)})`,
    buildBatchRectsScript(items),
    options.timeoutMs,
  )
  if (!result || typeof result !== 'object') return null
  if (zoom === 1) return result
  const scaled = {}
  for (const [id, rect] of Object.entries(result)) {
    scaled[id] = scaleRect(rect, zoom)
  }
  return scaled
}

export async function scrollWebviewBy(frame, deltaX, deltaY, hostX = 0, hostY = 0) {
  if (!frame || frame.isConnected === false) return false
  const zoom = getFrameZoomFactor(frame)
  const gx = Math.round(Number(hostX) / zoom)
  const gy = Math.round(Number(hostY) / zoom)
  const dx = Math.round(Number(deltaX) / zoom)
  const dy = Math.round(Number(deltaY) / zoom)
  if (dx === 0 && dy === 0) return false
  const fallback = `(() => { try { ${SHARED_DOM_HELPERS} return scrollAt(${gx}, ${gy}, ${dx}, ${dy}); } catch { return false; } })()`
  const res = await runFastOrInstall(frame, `scrollAt(${gx}, ${gy}, ${dx}, ${dy})`, fallback, 1200)
  return Boolean(res)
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
