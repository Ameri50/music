// Proxy mínimo para reproducir el audio público de Google Drive.
// Google responde 403 a las peticiones del navegador (hotlink), pero desde un
// Worker (servidor) la descarga funciona y se puede reenviar con soporte de
// Range, así ONDA usa su propio reproductor con la canción completa.
//
// Rutas:
//   GET /?id=<FILE_ID>   → audio (206 con Range)
//   GET /                → estado del proxy

const FILE_ID = /^[A-Za-z0-9_-]{10,}$/;
const REFERER = /^https:\/\/(ameri50\.github\.io|[\w-]+\.vercel\.app)(\/|$)|^http:\/\/localhost(:\d+)?(\/|$)/;

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Range',
  'Access-Control-Expose-Headers': 'Content-Length, Content-Range, Accept-Ranges',
};

const text = (body, status = 200) =>
  new Response(body, {
    status,
    headers: { ...cors, 'Content-Type': 'text/plain; charset=utf-8' },
  });

export default {
  async fetch(request) {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return text('Método no permitido', 405);
    }

    const id = url.searchParams.get('id');
    if (!id) {
      return text('ONDA Drive proxy activo. Usa ?id=<archivo>.');
    }
    if (!FILE_ID.test(id)) {
      return text('id inválido', 400);
    }

    // Evita que otros sitios usen el proxy; los reproductores siempre mandan
    // Referer de la página que reproduce.
    const referer = request.headers.get('Referer') || '';
    if (referer && referer !== 'null' && !REFERER.test(referer)) {
      return text('Origen no permitido', 403);
    }

    const upstreamUrl = new URL('https://drive.usercontent.google.com/download');
    upstreamUrl.searchParams.set('id', id);
    upstreamUrl.searchParams.set('export', 'download');
    upstreamUrl.searchParams.set('confirm', 't');

    const headers = new Headers();
    const range = request.headers.get('Range');
    if (range) headers.set('Range', range);

    let upstream;
    try {
      upstream = await fetch(upstreamUrl, {
        method: request.method === 'HEAD' ? 'GET' : request.method,
        headers,
        redirect: 'follow',
      });
    } catch {
      return text('No se pudo leer Google Drive', 502);
    }

    if (upstream.status === 401 || upstream.status === 403 || upstream.status === 404) {
      return text('Google Drive no entregó el archivo (¿es público?)', upstream.status);
    }
    if (!upstream.ok && upstream.status !== 206) {
      return text(`Google Drive respondió ${upstream.status}`, 502);
    }

    const out = new Headers(cors);
    out.set('Content-Type', upstream.headers.get('Content-Type') || 'audio/mpeg');
    out.set('Accept-Ranges', 'bytes');
    out.set('Cache-Control', 'public, max-age=86400');
    const length = upstream.headers.get('Content-Length');
    if (length) out.set('Content-Length', length);
    const contentRange = upstream.headers.get('Content-Range');
    if (contentRange) out.set('Content-Range', contentRange);

    return new Response(request.method === 'HEAD' ? null : upstream.body, {
      status: upstream.status,
      headers: out,
    });
  },
};
