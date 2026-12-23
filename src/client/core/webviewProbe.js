/**
 * 无 UI、无副作用的 guest 页面 DOM 探针与实时位置追踪器。
 * 所有脚本通过 webview.executeJavaScript 只读执行，完全不向目标网页注入任何 UI 元素，
 * 从而天然免疫 <dialog>.showModal() Top Layer、::backdrop 虚化、inert、pointer-events: none 与焦点陷阱。
 */

const DEFAULT_PROBE_TIMEOUT_MS = 3000
const PROBE_GLOBAL_KEY = '__dshBrowserMarkProbeV4'

const SHARED_DOM_HELPERS = `
  function getDocId() {
    if (!window.__dshBrowserMarkDocId) {
      window.__dshBrowserMarkDocId = 'doc-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    }
    return window.__dshBrowserMarkDocId;
  }

  const selectorCache = new Map();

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

  function getElWin(el) {
    return (el && el.ownerDocument && el.ownerDocument.defaultView) ? el.ownerDocument.defaultView : window;
  }

  function isMeaningful(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body' || tag === 'script' || tag === 'style' || tag === 'noscript') return false;
    const st = getElWin(el).getComputedStyle(el);
    if (st.display === 'none' || st.visibility === 'hidden' || parseFloat(st.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= 2 && r.height >= 2;
  }

  function isElementVisible(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el.isConnected === false) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) return false;
    let cur = el;
    let guard = 0;
    while (cur && cur.nodeType === 1 && guard < 60) {
      guard += 1;
      const tag = cur.tagName ? cur.tagName.toLowerCase() : '';
      if (tag === 'dialog' && !cur.hasAttribute('open')) return false;
      if (cur.hidden === true) return false;
      const st = getElWin(cur).getComputedStyle(cur);
      if (st.display === 'none' || st.visibility === 'hidden' || st.visibility === 'collapse' || parseFloat(st.opacity) === 0) {
        return false;
      }
      if (cur.parentElement) {
        cur = cur.parentElement;
      } else {
        const root = cur.getRootNode && cur.getRootNode();
        cur = root && root.host ? root.host : null;
      }
    }
    return true;
  }

  function isScrollContainer(el) {
    if (!el || el.nodeType !== 1) return false;
    const tag = el.tagName.toLowerCase();
    if (tag === 'html' || tag === 'body') return false;
    const st = getElWin(el).getComputedStyle(el);
    const overY = /(auto|scroll|overlay)/.test(st.overflowY) && el.scrollHeight > el.clientHeight + 2;
    const overX = /(auto|scroll|overlay)/.test(st.overflowX) && el.scrollWidth > el.clientWidth + 2;
    return overY || overX;
  }

  function isBackdropLike(el) {
    if (!el || el.nodeType !== 1) return false;
    const r = el.getBoundingClientRect();
    const win = getElWin(el);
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
      const st = getElWin(el).getComputedStyle(el);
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

  function rectsIntersect(a, b) {
    if (!a || !b) return false;
    const x1 = Math.max(a.x, b.x);
    const y1 = Math.max(a.y, b.y);
    const x2 = Math.min(a.x + a.width, b.x + b.width);
    const y2 = Math.min(a.y + a.height, b.y + b.height);
    return (x2 - x1) >= 2 && (y2 - y1) >= 2;
  }

  function isFixedContainingBlock(st) {
    if (!st) return false;
    if (st.transform && st.transform !== 'none') return true;
    if (st.filter && st.filter !== 'none') return true;
    if (st.perspective && st.perspective !== 'none') return true;
    if (st.contain && /(paint|layout|strict|content)/.test(st.contain)) return true;
    return false;
  }

  /**
   * 计算目标元素在当前视口以及所有生效的祖先裁剪容器（弹窗、overflow:auto/hidden 列表、iframe）内的可见边界。
   */
  function computeClipRect(el, offsetX = 0, offsetY = 0, includeSelfClip = false, frameChain = []) {
    let left = 0;
    let top = 0;
    let right = window.innerWidth || 0;
    let bottom = window.innerHeight || 0;
    if (right <= 0 || bottom <= 0) return null;

    const applyBoxClip = (cr, ox, oy, clipX, clipY) => {
      if (clipX) {
        left = Math.max(left, cr.left + ox);
        right = Math.min(right, cr.right + ox);
      }
      if (clipY) {
        top = Math.max(top, cr.top + oy);
        bottom = Math.min(bottom, cr.bottom + oy);
      }
    };

    // 先叠加外层同源 iframe 边界
    for (const fc of frameChain || []) {
      if (!fc || !fc.el) continue;
      const fr = fc.el.getBoundingClientRect();
      applyBoxClip(fr, fc.offsetX || 0, fc.offsetY || 0, true, true);
    }

    const walkAncestors = (startEl, ox, oy, includeStart) => {
      let cur = startEl;
      let prevPos = '';
      let started = false;
      let guard = 0;
      while (cur && cur.nodeType === 1 && guard < 60) {
        guard += 1;
        const tag = cur.tagName ? cur.tagName.toLowerCase() : '';
        if (tag === 'html' || tag === 'body') break;
        const st = getElWin(cur).getComputedStyle(cur);
        if (started) {
          // 遇到 position: fixed 子节点时，普通祖先不会裁剪它，除非祖先创建了 fixed 包含块
          if (prevPos === 'fixed' && !isFixedContainingBlock(st)) {
            break;
          }
          const clipAny = /^(hidden|auto|scroll|overlay)$/.test(st.overflowX || '') || /^(hidden|auto|scroll|overlay)$/.test(st.overflowY || '');
          const clipX = clipAny || st.overflowX === 'clip';
          const clipY = clipAny || st.overflowY === 'clip';
          if (clipX || clipY) {
            applyBoxClip(cur.getBoundingClientRect(), ox, oy, clipX, clipY);
          }
        } else if (includeStart) {
          const clipAny = /^(hidden|auto|scroll|overlay)$/.test(st.overflowX || '') || /^(hidden|auto|scroll|overlay)$/.test(st.overflowY || '');
          const clipX = clipAny || st.overflowX === 'clip';
          const clipY = clipAny || st.overflowY === 'clip';
          if (clipX || clipY) {
            applyBoxClip(cur.getBoundingClientRect(), ox, oy, clipX, clipY);
          }
        }
        prevPos = st.position || '';
        started = true;
        if (cur.parentElement) {
          cur = cur.parentElement;
        } else {
          const root = cur.getRootNode && cur.getRootNode();
          cur = root && root.host ? root.host : null;
        }
      }
    };

    walkAncestors(el, offsetX, offsetY, includeSelfClip);

    if (right - left < 2 || bottom - top < 2) return null;
    return {
      x: Math.round(left),
      y: Math.round(top),
      width: Math.round(right - left),
      height: Math.round(bottom - top),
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
    // 优先命中未卸载的 DOM 节点缓存（仅无跨文档路径走直连缓存，避免 iframe 偏移过期）
    if (!selector.includes(' >>> ')) {
      const cachedEl = selectorCache.get(selector);
      if (cachedEl && cachedEl.isConnected !== false) {
        return { el: cachedEl, offsetX: 0, offsetY: 0, frameChain: [] };
      }
      if (cachedEl) selectorCache.delete(selector);
    }
    const parts = selector.split(' >>> ').map((p) => p.trim()).filter(Boolean);
    if (parts.length === 0) return null;
    let root = document;
    let offsetX = 0;
    let offsetY = 0;
    const frameChain = [];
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
        if (parts.length === 1 && found.isConnected !== false) {
          if (selectorCache.size > 120) selectorCache.clear();
          selectorCache.set(selector, found);
        }
        return { el: found, offsetX, offsetY, frameChain };
      }
      if (isShadow) {
        if (!found.shadowRoot) return null;
        root = found.shadowRoot;
      } else if (found.tagName && found.tagName.toLowerCase() === 'iframe') {
        try {
          if (!found.contentDocument) return null;
          const fr = found.getBoundingClientRect();
          frameChain.push({ el: found, offsetX, offsetY });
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
      docId: getDocId(),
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
    if (ratio >= 0.02 && ratio <= 0.75) score += 60;
    else if (ratio < 0.005) score -= 40;
    return score;
  }

  /**
   * 为框选区域挑选最稳固的 DOM 锚点：
   * - 若框在弹窗内，锚点必须也在弹窗内（弹窗移动/内部滚动/关闭时框 100% 同步）；
   * - 优先锚定框内非滚动容器的内容块（其 boundingRect 天然跟随外层所有滚动与定位）；
   * - 若仅命中滚动容器本身，记录容器当时的 scrollLeft/scrollTop 以便精确扣除滚动差值。
   */
  function pickRegionAnchor(box, rawCandidates, detectedModal, modalPrefixParts) {
    const pool = [];
    const seen = new Set();
    const pushCandidate = (hit) => {
      if (!hit || !hit.el || seen.has(hit.el)) return;
      const tag = (hit.el.tagName || '').toLowerCase();
      if (tag === 'html' || tag === 'body') return;
      seen.add(hit.el);
      const modalEl = findModalAncestor(hit.el);
      if (detectedModal && modalEl !== detectedModal) return;
      const sel = buildSelector(hit.el, hit.prefixParts);
      if (!sel) return;
      const resolved = resolveDeepSelector(sel);
      if (!resolved || resolved.el !== hit.el) return;
      const r = hit.el.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) return;
      const isScroll = isScrollContainer(hit.el);
      const cx = r.left + hit.offsetX + r.width / 2;
      const cy = r.top + hit.offsetY + r.height / 2;
      const boxCx = box.left + box.width / 2;
      const boxCy = box.top + box.height / 2;
      const dist = Math.hypot(cx - boxCx, cy - boxCy);
      let score = 1000 - Math.min(800, dist);
      // 优先选择内容元素而非滚动壳子本身，确保内容滚时锚点直接跟着动
      if (!isScroll) score += 260;
      if (hit.el.id || hit.el.getAttribute('data-testid')) score += 120;
      const boxArea = Math.max(1, box.width * box.height);
      const area = r.width * r.height;
      if (area >= 16 && area <= boxArea * 4) score += 90;
      pool.push({ hit, sel, r, isScroll, score });
    };

    // 先采样选框中心和四个内缩点
    const samplePoints = [
      [box.left + box.width * 0.5, box.top + box.height * 0.5],
      [box.left + box.width * 0.25, box.top + box.height * 0.25],
      [box.left + box.width * 0.75, box.top + box.height * 0.25],
      [box.left + box.width * 0.25, box.top + box.height * 0.75],
      [box.left + box.width * 0.75, box.top + box.height * 0.75],
    ];
    for (const [px, py] of samplePoints) {
      pushCandidate(deepElementAt(document, px, py, 0, 0, []));
    }
    for (const hit of rawCandidates || []) {
      pushCandidate(hit);
    }
    if (detectedModal) {
      pushCandidate({ el: detectedModal, offsetX: 0, offsetY: 0, prefixParts: modalPrefixParts || [] });
    }

    pool.sort((a, b) => b.score - a.score);
    const best = pool[0];
    const modalSelector = detectedModal ? buildSelector(detectedModal, modalPrefixParts || []) : '';
    if (!best) {
      return {
        selector: '',
        offsetX: 0,
        offsetY: 0,
        width: box.width,
        height: box.height,
        isScrollContainer: false,
        anchorScrollX: 0,
        anchorScrollY: 0,
        captureScrollX: Math.round(window.scrollX || 0),
        captureScrollY: Math.round(window.scrollY || 0),
        inModal: Boolean(detectedModal),
        modalSelector,
      };
    }

    return {
      selector: best.sel,
      offsetX: Math.round(box.left - (best.r.left + best.hit.offsetX)),
      offsetY: Math.round(box.top - (best.r.top + best.hit.offsetY)),
      width: box.width,
      height: box.height,
      isScrollContainer: best.isScroll,
      anchorScrollX: best.isScroll ? Math.round(best.hit.el.scrollLeft || 0) : 0,
      anchorScrollY: best.isScroll ? Math.round(best.hit.el.scrollTop || 0) : 0,
      captureScrollX: Math.round(window.scrollX || 0),
      captureScrollY: Math.round(window.scrollY || 0),
      inModal: Boolean(detectedModal),
      modalSelector,
    };
  }

  function probeRegion(rx, ry, rw, rh) {
    const box = { left: rx, top: ry, right: rx + rw, bottom: ry + rh, width: rw, height: rh };
    const boxArea = Math.max(1, rw * rh);
    const cols = Math.max(3, Math.min(6, Math.ceil(box.width / 80)));
    const rows = Math.max(3, Math.min(6, Math.ceil(box.height / 70)));
    const seen = new Set();
    const hits = [];
    const rawHits = [];
    let detectedModal = null;
    let modalPrefixParts = [];

    for (let r = 0; r < rows; r += 1) {
      for (let c = 0; c < cols; c += 1) {
        const px = box.left + ((c + 0.5) / cols) * box.width;
        const py = box.top + ((r + 0.5) / rows) * box.height;
        const hit = deepElementAt(document, px, py, 0, 0, []);
        if (!hit || !hit.el || seen.has(hit.el)) continue;
        seen.add(hit.el);
        rawHits.push(hit);
        const elRect = hit.el.getBoundingClientRect();
        if (elRect.width * elRect.height > boxArea * 6 && elRect.width > window.innerWidth * 0.8) {
          continue;
        }
        const modalEl = findModalAncestor(hit.el);
        if (modalEl && !detectedModal) {
          detectedModal = modalEl;
          modalPrefixParts = hit.prefixParts || [];
        }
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
    const anchor = pickRegionAnchor(box, rawHits, detectedModal, modalPrefixParts);

    return {
      inModal: Boolean(detectedModal),
      modalLabel: detectedModal ? extractModalLabel(detectedModal) : '',
      includedElements,
      anchor,
      docId: getDocId(),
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
        if (!found || !found.el || !isElementVisible(found.el)) continue;
        const r = found.el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        out[spec.id] = toRect(r, found.offsetX, found.offsetY);
      } catch {}
    }
    return out;
  }

  function inferOffscreenDir(rect, clip) {
    if (!rect || !clip) return null;
    if (rect.y + rect.height <= clip.y + 2) return 'top';
    if (rect.y >= clip.y + clip.height - 2) return 'bottom';
    if (rect.x + rect.width <= clip.x + 2) return 'left';
    if (rect.x >= clip.x + clip.width - 2) return 'right';
    return null;
  }

  function inferVirtualScrollDir(spec) {
    if (!spec || spec.inModal) return null;
    const anchor = spec.anchor && typeof spec.anchor === 'object' ? spec.anchor : null;
    const savedY = anchor ? Number(anchor.captureScrollY) : Number(spec.scrollY);
    if (!Number.isFinite(savedY)) return null;
    const curY = Number(window.scrollY) || 0;
    if (Math.abs(curY - savedY) < 40) return null;
    return curY > savedY ? 'top' : 'bottom';
  }

  /**
   * 批量追踪所有待展示批注（元素选块 + 框选区域）在当前时刻的实时位置、裁剪区与可见性。
   */
  function trackPins(specs) {
    const out = {};
    const viewportClip = { x: 0, y: 0, width: window.innerWidth || 0, height: window.innerHeight || 0 };
    for (const spec of specs || []) {
      try {
        if (spec.kind === 'element' && spec.selector) {
          const found = resolveDeepSelector(spec.selector);
          if (!found || !found.el) {
            // 虚拟列表（如 Discourse 长帖）可能会卸载离屏楼层 DOM，按滚动位置给出离屏回跳方向
            out[spec.id] = { visible: false, rect: null, clip: null, offscreenDir: inferVirtualScrollDir(spec) };
            continue;
          }
          if (!isElementVisible(found.el)) {
            out[spec.id] = { visible: false, rect: null, clip: null, offscreenDir: null };
            continue;
          }
          const rect = toRect(found.el.getBoundingClientRect(), found.offsetX, found.offsetY);
          const clip = computeClipRect(found.el, found.offsetX, found.offsetY, false, found.frameChain);
          const visible = Boolean(clip && rectsIntersect(rect, clip));
          out[spec.id] = {
            visible,
            rect,
            clip,
            offscreenDir: visible ? null : inferOffscreenDir(rect, clip || viewportClip),
          };
          continue;
        }

        if (spec.kind === 'region') {
          const anchor = spec.anchor && typeof spec.anchor === 'object' ? spec.anchor : null;
          // 若属于弹窗内框选，先校验弹窗是否仍在屏幕上
          if (anchor && anchor.inModal && anchor.modalSelector) {
            const modalFound = resolveDeepSelector(anchor.modalSelector);
            if (!modalFound || !modalFound.el || !isElementVisible(modalFound.el)) {
              out[spec.id] = { visible: false, rect: null, clip: null, offscreenDir: null };
              continue;
            }
          }

          if (anchor && anchor.selector) {
            const found = resolveDeepSelector(anchor.selector);
            if (!found || !found.el) {
              out[spec.id] = { visible: false, rect: null, clip: null, offscreenDir: inferVirtualScrollDir(spec) };
              continue;
            }
            if (!isElementVisible(found.el)) {
              out[spec.id] = { visible: false, rect: null, clip: null, offscreenDir: null };
              continue;
            }
            const ar = found.el.getBoundingClientRect();
            let dxScroll = 0;
            let dyScroll = 0;
            if (anchor.isScrollContainer) {
              dxScroll = (found.el.scrollLeft || 0) - (Number(anchor.anchorScrollX) || 0);
              dyScroll = (found.el.scrollTop || 0) - (Number(anchor.anchorScrollY) || 0);
            }
            const rect = {
              x: Math.round(ar.left + found.offsetX + (Number(anchor.offsetX) || 0) - dxScroll),
              y: Math.round(ar.top + found.offsetY + (Number(anchor.offsetY) || 0) - dyScroll),
              width: Math.max(1, Math.round(Number(anchor.width) || spec.rect?.width || 1)),
              height: Math.max(1, Math.round(Number(anchor.height) || spec.rect?.height || 1)),
            };
            const clip = computeClipRect(
              found.el,
              found.offsetX,
              found.offsetY,
              Boolean(anchor.isScrollContainer),
              found.frameChain,
            );
            const visible = Boolean(clip && rectsIntersect(rect, clip));
            out[spec.id] = {
              visible,
              rect,
              clip,
              offscreenDir: visible ? null : inferOffscreenDir(rect, clip || viewportClip),
            };
            continue;
          }

          // 无 DOM 锚点时回退文档滚动坐标（弹窗无锚点时检查当前是否仍有打开的弹窗）
          if (spec.inModal) {
            let hasOpenModal = false;
            try {
              const modals = document.querySelectorAll(MODAL_SELECTOR);
              for (const m of modals) {
                if (isElementVisible(m)) {
                  hasOpenModal = true;
                  break;
                }
              }
            } catch {}
            if (!hasOpenModal || !spec.rect) {
              out[spec.id] = { visible: false, rect: null, clip: null, offscreenDir: null };
              continue;
            }
            const rect = { ...spec.rect };
            const visible = rectsIntersect(rect, viewportClip);
            out[spec.id] = { visible, rect, clip: viewportClip, offscreenDir: visible ? null : inferOffscreenDir(rect, viewportClip) };
            continue;
          }

          if (!spec.rect) {
            out[spec.id] = { visible: false, rect: null, clip: null, offscreenDir: null };
            continue;
          }
          const capScrollX = anchor ? Number(anchor.captureScrollX) || 0 : Number(spec.scrollX) || 0;
          const capScrollY = anchor ? Number(anchor.captureScrollY) || 0 : Number(spec.scrollY) || 0;
          const dx = Math.round((window.scrollX || 0) - capScrollX);
          const dy = Math.round((window.scrollY || 0) - capScrollY);
          const rect = {
            x: Math.round(spec.rect.x - dx),
            y: Math.round(spec.rect.y - dy),
            width: Math.max(1, Math.round(spec.rect.width)),
            height: Math.max(1, Math.round(spec.rect.height)),
          };
          const visible = rectsIntersect(rect, viewportClip);
          out[spec.id] = { visible, rect, clip: viewportClip, offscreenDir: visible ? null : inferOffscreenDir(rect, viewportClip) };
        }
      } catch {
        out[spec.id] = { visible: false, rect: null, clip: null, offscreenDir: null };
      }
    }
    return out;
  }

  function scrollToSpec(spec) {
    if (!spec) return false;
    if (spec.kind === 'element' && spec.selector) {
      const found = resolveDeepSelector(spec.selector);
      if (found && found.el && typeof found.el.scrollIntoView === 'function') {
        found.el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
        return true;
      }
    }
    const anchor = spec.anchor && typeof spec.anchor === 'object' ? spec.anchor : null;
    if (anchor && anchor.selector) {
      const found = resolveDeepSelector(anchor.selector);
      if (found && found.el) {
        if (anchor.isScrollContainer && typeof found.el.scrollTo === 'function') {
          found.el.scrollTo({ left: Number(anchor.anchorScrollX) || 0, top: Number(anchor.anchorScrollY) || 0, behavior: 'smooth' });
        }
        if (typeof found.el.scrollIntoView === 'function') {
          found.el.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
          return true;
        }
      }
    }
    if (!spec.inModal) {
      const sx = anchor ? Number(anchor.captureScrollX) || 0 : Number(spec.scrollX) || 0;
      const sy = anchor ? Number(anchor.captureScrollY) || 0 : Number(spec.scrollY) || 0;
      window.scrollTo({ left: sx, top: sy, behavior: 'smooth' });
      return true;
    }
    return false;
  }

  function scrollAt(x, y, dx, dy) {
    const hit = deepElementAt(document, Number(x), Number(y), 0, 0, []);
    let cur = hit && hit.el ? hit.el : null;
    while (cur && cur.nodeType === 1) {
      const tag = cur.tagName.toLowerCase();
      if (tag === 'html' || tag === 'body') break;
      const st = getElWin(cur).getComputedStyle(cur);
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

  // 只读布局/滚动版本号观察器（零 UI DOM 注入，关闭标记时可完整卸载）
  const watchState = { active: false, rev: 1, cleanup: null };
  function bumpRev() {
    watchState.rev += 1;
  }
  function startWatch() {
    if (watchState.active) return watchState.rev;
    watchState.active = true;
    watchState.rev += 1;
    const onScroll = () => bumpRev();
    const onResize = () => bumpRev();
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    let ro = null;
    if (typeof ResizeObserver === 'function' && document.body) {
      ro = new ResizeObserver(bumpRev);
      ro.observe(document.body);
    }
    let mo = null;
    if (typeof MutationObserver === 'function' && document.body) {
      // 捕捉弹窗打开/关闭/移动等关键结构变动
      mo = new MutationObserver(bumpRev);
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open', 'hidden', 'aria-hidden', 'data-state'],
      });
    }
    watchState.cleanup = () => {
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
      if (ro) ro.disconnect();
      if (mo) mo.disconnect();
    };
    return watchState.rev;
  }
  function stopWatch() {
    if (!watchState.active) return true;
    watchState.active = false;
    try { watchState.cleanup && watchState.cleanup(); } catch {}
    watchState.cleanup = null;
    return true;
  }
  function trackPinsIfChanged(specs, lastRev, force) {
    if (!watchState.active) startWatch();
    const rev = watchState.rev;
    if (!force && rev === lastRev) {
      return { changed: false, rev, docId: getDocId(), viewport: { width: window.innerWidth, height: window.innerHeight } };
    }
    return {
      changed: true,
      rev,
      docId: getDocId(),
      viewport: { width: window.innerWidth, height: window.innerHeight },
      pins: trackPins(specs),
    };
  }
`

const INSTALL_HELPERS_SCRIPT = `(() => {
  if (!window.${PROBE_GLOBAL_KEY}) {
    ${SHARED_DOM_HELPERS}
    window.${PROBE_GLOBAL_KEY} = {
      probeAt,
      probeRegion,
      batchRects,
      trackPins,
      trackPinsIfChanged,
      startWatch,
      stopWatch,
      scrollToSpec,
      scrollAt,
    };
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

export function buildTrackPinsScript(specs) {
  if (!Array.isArray(specs) || specs.length === 0) return null
  return `(() => {
    try {
      ${SHARED_DOM_HELPERS}
      return trackPins(${JSON.stringify(specs)});
    } catch {
      return {};
    }
  })()`
}

export function normalizePageDocKey(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return ''
  try {
    const u = new URL(rawUrl)
    let pathname = u.pathname.replace(/\/+$/, '') || '/'
    // 兼容 Discourse 等滚楼层自动改 URL 末尾楼层号的论坛（/t/<slug>/<topicId>/<postNo> -> /t/<slug>/<topicId>）
    const discourseMatch = /^(\/t\/[^/]+\/\d+)\/\d+$/.exec(pathname)
    if (discourseMatch) pathname = discourseMatch[1]
    return `${u.origin}${pathname}`
  } catch {
    return rawUrl.split('#')[0].split('?')[0].replace(/\/+$/, '')
  }
}

export function isSamePageDocument(item, activeDocId, activeUrl) {
  if (!item) return false
  const itemKey = normalizePageDocKey(item.pageUrl)
  const activeKey = normalizePageDocKey(activeUrl)
  if (item.docId && activeDocId) {
    if (item.docId === activeDocId) {
      return !itemKey || !activeKey || itemKey === activeKey
    }
    return false
  }
  if (!itemKey || !activeKey) return true
  return itemKey === activeKey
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
    return fallbackScript ? executeWebviewScript(frame, fallbackScript, timeoutMs) : null
  }
  try {
    const win = frame.contentWindow
    if (win && typeof win.eval === 'function' && fallbackScript) {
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
  const anchor = result.anchor ? { ...result.anchor, captureZoom: actualZoom } : null
  if (actualZoom !== 1 && Array.isArray(result.includedElements)) {
    return {
      ...result,
      anchor,
      includedElements: result.includedElements.map((el) => ({
        ...el,
        rect: scaleRect(el.rect, actualZoom),
      })),
      zoomFactor: actualZoom,
    }
  }
  return { ...result, anchor, zoomFactor: actualZoom }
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

function toPinTrackSpec(item) {
  const anchor = item.anchor && typeof item.anchor === 'object' ? item.anchor : null
  const capZoom = Number(anchor?.captureZoom) || 1
  const guestRect = item.rect && capZoom !== 1
    ? {
        x: Math.round(item.rect.x / capZoom),
        y: Math.round(item.rect.y / capZoom),
        width: Math.max(1, Math.round(item.rect.width / capZoom)),
        height: Math.max(1, Math.round(item.rect.height / capZoom)),
      }
    : item.rect
  return {
    id: item.id,
    kind: item.kind,
    selector: item.selector || '',
    rect: guestRect,
    scrollX: Number(item.scrollX) || 0,
    scrollY: Number(item.scrollY) || 0,
    inModal: Boolean(item.inModal),
    anchor,
  }
}

export async function trackPinLayouts(frame, items, options = {}) {
  if (!frame || frame.isConnected === false || !Array.isArray(items) || items.length === 0) {
    return null
  }
  const hostVp = options.hostViewport || getHostViewportFromFrame(frame)
  const specs = items.map(toPinTrackSpec)
  const lastRev = Number(options.lastRev) || 0
  const force = Boolean(options.force)
  const fallback = `(() => { try { ${SHARED_DOM_HELPERS} return { changed: true, rev: ${lastRev + 1}, viewport: { width: window.innerWidth, height: window.innerHeight }, pins: trackPins(${JSON.stringify(specs)}) }; } catch { return null; } })()`
  const res = await runFastOrInstall(
    frame,
    `trackPinsIfChanged(${JSON.stringify(specs)}, ${lastRev}, ${force ? 'true' : 'false'})`,
    fallback,
    options.timeoutMs ?? 1500,
  )
  if (!res || typeof res !== 'object') return null
  if (!res.changed) return { changed: false, rev: res.rev, docId: res.docId || '', pins: null }

  const actualZoom = getFrameZoomFactor(frame, hostVp, res.viewport)
  const pins = {}
  for (const [id, entry] of Object.entries(res.pins || {})) {
    if (!entry) continue
    pins[id] = {
      visible: Boolean(entry.visible),
      rect: entry.rect ? scaleRect(entry.rect, actualZoom) : null,
      clip: entry.clip ? scaleRect(entry.clip, actualZoom) : null,
      offscreenDir: entry.offscreenDir || null,
    }
  }
  return { changed: true, rev: res.rev, docId: res.docId || '', pins }
}

export async function stopPinWatch(frame) {
  if (!frame || frame.isConnected === false || typeof frame.executeJavaScript !== 'function') return false
  await executeWebviewScript(
    frame,
    `(() => { const p = window.${PROBE_GLOBAL_KEY}; return p && p.stopWatch ? p.stopWatch() : true; })()`,
    800,
  )
  return true
}

export async function scrollToPin(frame, item) {
  if (!frame || frame.isConnected === false || !item) return false
  const spec = toPinTrackSpec(item)
  const fallback = `(() => { try { ${SHARED_DOM_HELPERS} return scrollToSpec(${JSON.stringify(spec)}); } catch { return false; } })()`
  const res = await runFastOrInstall(frame, `scrollToSpec(${JSON.stringify(spec)})`, fallback, 1500)
  return Boolean(res)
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
