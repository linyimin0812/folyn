/**
 * Sandbox bootstrap injector for HTML Preview.
 *
 * `HtmlPreview` renders arbitrary vault `.html` content inside an iframe with
 * `sandbox="allow-scripts"` only (no `allow-same-origin`) so inline scripts
 * cannot reach `parent.window.__TAURI__` / parent localStorage (privilege
 * escalation). The two legitimate operations that the old `onLoad` handler
 * performed via same-origin parent-DOM access — force light canvas + intercept
 * anchor clicks for in-document navigation — operate on the iframe's OWN
 * document, so they can be inlined into the srcDoc itself. The iframe's inline
 * script touching its own document is same-origin-to-itself and safe.
 *
 * Parsing uses `DOMParser.parseFromString(rawHtml, 'text/html')` — parsing
 * never executes scripts, so this injection is safe to run on untrusted HTML.
 */

import { IFRAME_KEY_FORWARDER } from '@/utils/iframeShortcuts';
import { collectTextIndex, nearestHeadingText, offsetForBoundary, rangeFromOffsets } from '@/comments/domAnchor';

const BOOTSTRAP_STYLE = 'html,body{color-scheme:light !important;background:#fff !important}';

const BOOTSTRAP_SCRIPT = `(function(){
  document.addEventListener('click', function(ev){
    var a = ev.target && ev.target.closest && ev.target.closest('a');
    if(!a) return;
    var href = a.getAttribute('href');
    if(!href) return;
    ev.preventDefault();
    if(href.charAt(0) === '#'){
      var id = href.slice(1);
      var target = document.querySelector(href) || document.querySelector('[name="'+id+'"]');
      if(target && target.scrollIntoView) target.scrollIntoView({behavior:'smooth'});
    }
    // ponytail: non-# href stays a dead link, matching the pre-fix onLoad behavior.
  });
  // No file drag forwarding here: OS-originated drags are consumed by
  // Tauri's native drag-drop handler at the AppKit level before WebKit sees
  // them (dragDropEnabled: true), so the window-level useOsFileDragDrop gets
  // every drop regardless of which iframe is under the cursor — this
  // sandboxed document never sees file drag/drop events, and WKWebView's
  // old default-drop-navigates-the-iframe hazard no longer applies.
})();
${IFRAME_KEY_FORWARDER}`;

/**
 * Inject the bootstrap `<style>` (light canvas) + `<script>` (anchor nav) into
 * a raw HTML string, returning a srcDoc-safe document string. Fragment HTML
 * (no head/body) is normalized into a full document by DOMParser; `doc.head`
 * and `doc.body` are guaranteed to exist under `text/html` parsing.
 */
export interface InjectPreviewBootstrapOptions {
  /** When set, inject the comment-selection bridge tagged with this channel. */
  commentChannel?: string;
}

/**
 * Selection/marker bridge for the sandboxed HTML preview.
 *
 * The iframe keeps its opaque origin (no allow-same-origin): the bridge
 * reports visible text + picked block offsets + click offsets to the parent and
 * renders text highlights in its own document. Comment bodies, thread state,
 * storage and AI live entirely in the parent; the iframe never receives them.
 */
export function buildCommentBridgeScript(channel: string): string {
  const runtime = [
    `var collectTextIndex = ${collectTextIndex.toString()};`,
    `var nearestHeadingText = ${nearestHeadingText.toString()};`,
    `var offsetForBoundary = ${offsetForBoundary.toString()};`,
    `var rangeFromOffsets = ${rangeFromOffsets.toString()};`,
  ].join('\n');
  return `(function(){
  var CHANNEL = ${JSON.stringify(channel)};
  ${runtime}
  var root = document.body;
  if (!root) return;
  function post(type, payload) {
    try {
      var msg = { source: 'folyn-html-preview', channel: CHANNEL, type: type };
      if (payload) { for (var k in payload) { if (Object.prototype.hasOwnProperty.call(payload, k)) msg[k] = payload[k]; } }
      window.parent.postMessage(msg, '*');
    } catch (e) {}
  }
  var index = collectTextIndex(root);
  var lastText = index.text;
  var lastItems = [];
  var mutationTimer = null;

  function renderHighlights(items) {
    if (typeof CSS === 'undefined' || !CSS.highlights || typeof Highlight === 'undefined') return;
    var names = { normal: 'fc-normal', pending: 'fc-pending', active: 'fc-active', draft: 'fc-draft' };
    var groups = { normal: [], pending: [], active: [], draft: [] };
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      var group = groups[it.state];
      if (!group) continue;
      var range = rangeFromOffsets(index, it.start, it.end);
      if (range) group.push(range);
    }
    for (var key in groups) {
      if (!Object.prototype.hasOwnProperty.call(groups, key)) continue;
      var name = names[key];
      if (groups[key].length > 0) {
        var hl = new Highlight();
        for (var j = 0; j < groups[key].length; j++) hl.add(groups[key][j]);
        CSS.highlights.set(name, hl);
      } else {
        CSS.highlights.delete(name);
      }
    }
  }

  function refreshIndex() {
    var next = collectTextIndex(root);
    var changed = next.text !== lastText;
    index = next;
    if (changed) {
      lastText = index.text;
      post('text', { text: index.text });
    } else if (lastItems.length > 0) {
      renderHighlights(lastItems);
    }
    return changed;
  }

  // Picking is explicitly armed by the host. Ordinary text selection never
  // creates a comment or interferes with the page's native copy gesture.
  var picking = false;
  var hovered = null;
  function blockAt(target) {
    if (!(target instanceof Element) || !root.contains(target)) return null;
    var el = target;
    while (el && el !== root) {
      var display = getComputedStyle(el).display;
      if (el.matches('p,li,td,th,pre,blockquote,h1,h2,h3,h4,h5,h6,figcaption,caption,dt,dd,button,summary') ||
          (display && display !== 'inline' && display !== 'contents' && display !== 'none')) {
        return el;
      }
      el = el.parentElement;
    }
    return target === root ? null : target;
  }
  function markBlock(el) {
    if (hovered === el) return;
    if (hovered) hovered.removeAttribute('data-folyn-pick-target');
    hovered = el;
    if (hovered) hovered.setAttribute('data-folyn-pick-target', '');
  }
  function setPicking(on) {
    picking = on;
    root.toggleAttribute('data-folyn-picking', on);
    if (!on) markBlock(null);
  }
  function pickBlock(ev) {
    if (!picking || ev.button !== 0) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    var block = blockAt(ev.target);
    if (!block) { post('empty-block'); return; }
    refreshIndex();
    var first = null, last = null;
    for (var i = 0; i < index.segments.length; i++) {
      var seg = index.segments[i];
      if (!block.contains(seg.node)) {
        if (first) break;
        continue;
      }
      if (!seg.node.data.trim()) continue;
      if (!first) first = seg;
      last = seg;
    }
    if (!first) {
      post('empty-block');
      return;
    }
    var heading = nearestHeadingText(root, first.node);
    setPicking(false);
    post('block', { start: first.start, end: last.end, heading: heading, x: ev.clientX, y: ev.clientY });
  }

  function scheduleRefresh() {
    if (mutationTimer) clearTimeout(mutationTimer);
    mutationTimer = setTimeout(function () {
      mutationTimer = null;
      refreshIndex();
    }, 120);
  }

  if (document.head) {
    var style = document.createElement('style');
    style.setAttribute('data-folyn-preview', 'comment-style');
    style.textContent = '::highlight(fc-normal){text-decoration-line:underline;text-decoration-thickness:1px;text-underline-offset:3px;text-decoration-color:#d9a400;}'
      + '::highlight(fc-pending){text-decoration-line:underline;text-decoration-thickness:1px;text-underline-offset:3px;text-decoration-color:#e07b18;}'
      + '::highlight(fc-active){background-color:rgba(255,214,102,0.28);}'
      + '::highlight(fc-draft){background-color:rgba(64,156,255,0.26);}'
      + 'body[data-folyn-picking],body[data-folyn-picking] *{cursor:crosshair!important;-webkit-user-select:none!important;user-select:none!important;}'
      + '[data-folyn-pick-target]{outline:2px solid #e27511!important;outline-offset:1px!important;box-shadow:inset 0 0 0 100vmax rgba(240,128,24,.08)!important;}'
      + '@media(prefers-contrast:more){[data-folyn-pick-target]{outline-width:3px!important;}}';
    document.head.appendChild(style);
  }

  window.addEventListener('pointerover', function (ev) {
    if (picking) markBlock(blockAt(ev.target));
  }, true);
  document.addEventListener('mouseleave', function () { markBlock(null); });
  function interceptPress(ev) {
    if (!picking || ev.button !== 0) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    markBlock(blockAt(ev.target));
  }
  window.addEventListener('pointerdown', interceptPress, true);
  window.addEventListener('mousedown', interceptPress, true);
  window.addEventListener('click', pickBlock, true);
  window.addEventListener('keydown', function (ev) {
    if (!picking || ev.key !== 'Escape') return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
    setPicking(false);
    post('cancel-pick');
  }, true);
  document.addEventListener('click', function (ev) {
    var sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    if (!lastItems.length) return;
    var target = ev.target;
    if (target && target.closest && target.closest('a,button,input,textarea,select,[contenteditable="true"]')) return;
    refreshIndex();
    var cr = null;
    if (document.caretRangeFromPoint) cr = document.caretRangeFromPoint(ev.clientX, ev.clientY);
    else if (document.caretPositionFromPoint) {
      var pos = document.caretPositionFromPoint(ev.clientX, ev.clientY);
      if (pos) { cr = document.createRange(); cr.setStart(pos.offsetNode, pos.offset); cr.collapse(true); }
    }
    if (!cr || !root.contains(cr.startContainer)) return;
    var off = offsetForBoundary(index, cr.startContainer, cr.startOffset || 0);
    if (off == null) return;
    post('click', { offset: off, x: ev.clientX, y: ev.clientY });
  });

  try {
    new MutationObserver(scheduleRefresh).observe(root, {
      childList: true, subtree: true, characterData: true
    });
  } catch (e) {}

  window.addEventListener('message', function (ev) {
    var d = ev.data;
    if (!d || typeof d !== 'object' || d.source !== 'folyn-comments-host' || d.channel !== CHANNEL) return;
    if (ev.source !== window.parent) return;
    if (d.type === 'pick-mode') {
      setPicking(d.enabled === true);
    } else if (d.type === 'highlight') {
      lastItems = Array.isArray(d.items) ? d.items : [];
      renderHighlights(lastItems);
    } else if (d.type === 'scroll') {
      refreshIndex();
      var r = rangeFromOffsets(index, d.start, d.end);
      if (r) {
        var el = r.startContainer.parentElement || root;
        if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    }
  });

  post('ready');
  post('text', { text: index.text });
  setTimeout(function () { refreshIndex(); }, 200);
})();`;
}

export function injectPreviewBootstrap(
  rawHtml: string,
  options?: InjectPreviewBootstrapOptions,
): string {
  const commentChannel = options?.commentChannel;
  if (!rawHtml || !rawHtml.trim()) {
    // ponytail: empty input still needs a valid (sandboxed) document so the
    // iframe renders a white canvas instead of inheriting parent dark theme.
    const commentScript = commentChannel
      ? `<script data-folyn-preview="comments">${buildCommentBridgeScript(commentChannel)}</script>`
      : '';
    return `<!DOCTYPE html><html><head><style data-folyn-preview="light">${BOOTSTRAP_STYLE}</style></head><body><script data-folyn-preview="anchors">${BOOTSTRAP_SCRIPT}</script>${commentScript}</body></html>`;
  }

  let doc: Document;
  try {
    doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  } catch {
    // ponytail: DOMParser doesn't throw in practice; guard for non-browser envs.
    return rawHtml;
  }

  // Light-theme style — injected once. If the document already contains an
  // identical rule we still inject; CSS de-dupes, and the !important ensures
  // the white canvas wins over any inherited dark color-scheme.
  const style = doc.createElement('style');
  style.setAttribute('data-folyn-preview', 'light');
  style.textContent = BOOTSTRAP_STYLE;
  doc.head.appendChild(style);

  const script = doc.createElement('script');
  script.setAttribute('data-folyn-preview', 'anchors');
  script.textContent = BOOTSTRAP_SCRIPT;
  doc.body.appendChild(script);

  if (commentChannel) {
    const commentScript = doc.createElement('script');
    commentScript.setAttribute('data-folyn-preview', 'comments');
    commentScript.textContent = buildCommentBridgeScript(commentChannel);
    doc.body.appendChild(commentScript);
  }

  const doctype = doc.doctype ? `<!DOCTYPE ${doc.doctype.name}>` : '<!DOCTYPE html>';
  return `${doctype}${doc.documentElement.outerHTML}`;
}
