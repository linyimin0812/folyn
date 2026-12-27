// Read metadata from the loaded document so relative paths respect <base>.
(() => {
  const icons = [];
  const touch = [];
  for (const link of document.querySelectorAll('link[rel][href]')) {
    const rel = link.rel.toLowerCase().split(/\s+/);
    const list = rel.includes('icon') ? icons : rel.includes('apple-touch-icon') ? touch : null;
    if (!list || list.length >= 4 || !link.getAttribute('href').trim()) continue;
    if (link.media && !matchMedia(link.media).matches) continue;
    const href = link.href;
    if (href.length <= 32768 && /^(https?:\/\/|data:image\/)/i.test(href)) list.push(href);
  }
  return { url: location.href, icons: [...icons, ...touch].slice(0, 4) };
})()
