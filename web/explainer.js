'use strict';
// explainer.js: CB.explainer, Markdown rendered as an explainer page: the document as plan.js renders
// it (markdown.js, Mermaid, coloured code), with each ```flow block drawn as SVG swimlanes
// (explainerutil) and its view chips switching what it highlights. Wherever Mermaid renders
// (renderMermaid: the plan, the editor's preview, the QA report), flows render too.
(() => {
  const CB = window.CB;
  const U = explainerutil;

  function drawFlow(block, view = '') {
    const src = block.querySelector('.flow-src');
    if (!src) return;
    let host = block.querySelector(':scope > .flow-svg');
    if (!host) {
      host = document.createElement('div');
      host.className = 'flow-svg';
      block.prepend(host);
    }
    host.innerHTML = U.flowHTML(src.textContent, { view });
    block.classList.add('done');
  }

  // flows draws every ```flow block under root not drawn yet.
  function flows(root) {
    if (!root || !root.querySelectorAll) return;
    for (const b of root.querySelectorAll('.flow-block:not(.done)')) drawFlow(b);
  }

  // render fills el with md rendered as an explainer (view: the view each flow starts on).
  function render(el, md, { view = '' } = {}) {
    if (!el) return;
    el.textContent = '';
    el.classList.add('md-doc', 'md-body', 'fx-doc');
    const frag = dropForeignClasses(sanitizeMarkdownHTML(renderMarkdownDoc(String(md || ''))));
    for (const pre of frag.querySelectorAll('pre[data-lang]')) pre.innerHTML = highlightFence(pre.textContent, pre.dataset.lang);
    el.appendChild(frag);
    for (const b of el.querySelectorAll('.flow-block')) drawFlow(b, view);
    if (typeof renderMermaid === 'function') renderMermaid(el);
  }

  document.addEventListener('click', e => {
    const chip = e.target.closest('[data-fx-view]');
    const block = chip && chip.closest('.flow-block, .fx-host');
    if (!block) return;
    e.preventDefault();
    if (block.classList.contains('flow-block')) drawFlow(block, chip.dataset.fxView);
    else block.dispatchEvent(new CustomEvent('fx:view', { detail: { view: chip.dataset.fxView }, bubbles: true }));
  });

  if (typeof window.renderMermaid === 'function') {
    const mermaidOnly = window.renderMermaid;
    window.renderMermaid = root => { flows(root); return mermaidOnly(root); };
  }

  CB.explainer = { render, flows, drawFlow };
})();
