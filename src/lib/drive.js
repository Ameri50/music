// Biblioteca pública de Google Drive. El manifiesto lo regenera GitHub
// Actions cada pocos minutos (scripts/sync-drive.mjs); aquí solo se lee.
const MANIFEST_FILE = 'drive-library.json';
const DRIVE_OWNER = 'drive';
// Fechas fijas: la biblioteca de Drive se ordena antes que lo subido a mano.
const BASE_TIME = 1700000000000;

export const DRIVE_ID_PREFIX = 'drive-';

export const driveId = (rawId) => `${DRIVE_ID_PREFIX}${rawId}`;

// Proxy propio (worker/drive-proxy.js): es la única forma de que el navegador
// reciba el audio de Drive con Range y CORS. Sin proxy, Google bloquea el
// hotlink y se usa su reproductor incrustado como alternativa.
export const DRIVE_STREAM_BASE = import.meta.env.VITE_DRIVE_STREAM_BASE || '';

export const driveStreamUrl = (fileId) =>
  `${DRIVE_STREAM_BASE}?id=${encodeURIComponent(fileId)}`;

export const isDriveItem = (item) =>
  item?.source === 'drive' || String(item?.id || '').startsWith(DRIVE_ID_PREFIX);

const driveCoverUrl = (coverId) =>
  coverId ? `https://lh3.googleusercontent.com/d/${encodeURIComponent(coverId)}=w600` : '';

export async function fetchDriveLibrary() {
  const url = new URL(MANIFEST_FILE, document.baseURI);
  url.searchParams.set('v', String(Date.now()));
  const res = await fetch(url.href, { cache: 'no-store' });
  if (!res.ok) throw new Error(`manifiesto de Drive ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data?.albums) || !Array.isArray(data?.tracks)) {
    throw new Error('manifiesto de Drive inválido');
  }
  return data;
}

function toAlbums(manifest) {
  return manifest.albums.map((album, index) => ({
    id: driveId(album.id),
    name: album.name,
    artist: album.artist || '',
    coverUrl: driveCoverUrl(album.coverId),
    aliases: Array.isArray(album.aliases) ? album.aliases.filter(Boolean) : [],
    source: 'drive',
    ownerUid: DRIVE_OWNER,
    createdAt: BASE_TIME + (Number(album.order) || index) * 1000,
  }));
}

function toTracks(manifest) {
  return manifest.tracks.map((track, index) => ({
    id: driveId(track.id),
    driveId: track.id,
    albumId: driveId(track.albumId),
    title: track.title,
    artist: track.artist || '',
    duration: 0,
    fileName: track.fileName || '',
    addedAt: BASE_TIME + (Number(track.order) || index),
    source: 'drive',
    ownerUid: DRIVE_OWNER,
    synced: true,
  }));
}

export function mergeDriveLibrary(manifest, localAlbums, localTracks) {
  const localAlbumById = new Map(localAlbums.map((album) => [album.id, album]));
  const localTrackById = new Map(localTracks.map((track) => [track.id, track]));

  const albums = toAlbums(manifest).map((album) => ({
    ...album,
    coverBlob: localAlbumById.get(album.id)?.coverBlob || null,
  }));
  const tracks = toTracks(manifest).map((track) => {
    const local = localTrackById.get(track.id);
    return {
      ...track,
      blob: local?.blob,
      duration: Number(local?.duration) || 0,
    };
  });
  return { albums, tracks };
}

export function staleDriveIds(manifest, localAlbums, localTracks) {
  const albumIds = new Set(manifest.albums.map((album) => driveId(album.id)));
  const trackIds = new Set(manifest.tracks.map((track) => driveId(track.id)));
  return {
    albumIds: localAlbums
      .filter(isDriveItem)
      .map((album) => album.id)
      .filter((id) => !albumIds.has(id)),
    trackIds: localTracks
      .filter(isDriveItem)
      .map((track) => track.id)
      .filter((id) => !trackIds.has(id)),
  };
}
