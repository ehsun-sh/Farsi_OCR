// Downloads a model file inside a worker, keeps it in Cache Storage and reports
// progress to the page as {kind: 'download', url, loaded, total, cached}.
export async function loadCached(url, cacheName) {
  let cache = null;
  try {
    cache = await caches.open(cacheName);
    const hit = await cache.match(url);
    if (hit) {
      const buf = new Uint8Array(await hit.arrayBuffer());
      self.postMessage({kind: 'download', url, loaded: buf.length, total: buf.length, cached: true});
      return buf;
    }
  } catch { cache = null; }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
  const total = +response.headers.get('content-length') || 0;
  const reader = response.body.getReader();
  const parts = [];
  let loaded = 0, last = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    parts.push(value);
    loaded += value.length;
    const now = performance.now();
    if (now - last > 200) { last = now; self.postMessage({kind: 'download', url, loaded, total, cached: false}); }
  }
  const buf = new Uint8Array(loaded);
  let offset = 0;
  for (const p of parts) { buf.set(p, offset); offset += p.length; }
  self.postMessage({kind: 'download', url, loaded, total: loaded, cached: false});
  if (cache) cache.put(url, new Response(buf.slice(), {headers: {'content-type': 'application/octet-stream'}})).catch(() => {});
  return buf;
}
