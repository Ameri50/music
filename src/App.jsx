import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getAlbums,
  getTracks,
  putAlbum,
  putTrack,
  removeAlbum,
  removeTrack,
} from './lib/db';
import {
  fetchSpotifyMeta,
  fmtTotal,
  isAudioFile,
  normalizeAudioFile,
  parseFileName,
  parseSpotifyAlbum,
  readDuration,
  uid,
} from './lib/utils';
import {
  authErrorMessage,
  completeGoogleRedirect,
  deleteAlbumCloud,
  deleteTrackCloud,
  downloadTrackAudio,
  fetchCloudLibrary,
  mergeCloudLibrary,
  pushLocalLibrary,
  saveAlbumCloud,
  saveTrackCloud,
  signInUser,
  signInWithGoogle,
  signOutUser,
  staleLocalItems,
  storageErrorMessage,
  uploadAlbumCover,
  uploadTrackAudio,
  watchAuth,
} from './lib/cloud';
import {
  DRIVE_STREAM_BASE,
  driveStreamUrl,
  fetchDriveLibrary,
  isDriveItem,
  mergeDriveLibrary,
  staleDriveIds,
} from './lib/drive';
import { useObjectUrl } from './lib/useObjectUrl';
import AlbumCover from './components/AlbumCover';
import Player from './components/Player';
import TrackList from './components/TrackList';
import Login from './components/Login';

const PLAYLIST_URL =
  'https://youtube.com/playlist?list=OLAK5uy_lp0eCIgHOF-u_WvpBMef-eVNUDAwT14tg&si=gZ08a4L7MEKGStsB';
const REAL_HASTA_SPOTIFY =
  'https://open.spotify.com/intl-es/album/4Gqg391dMB9BA7pPW331Ag?si=H5XjjPQgSJ6eOvgiylsMvA';
const REPEAT_CYCLE = { all: 'one', one: 'off', off: 'all' };

const nameKey = (name = '') =>
  String(name)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '');

// Un álbum vacío que dejó una subida fallida no debe duplicar el álbum que
// ahora viene de Drive. Si tiene canciones, se respeta.
function hideDuplicateCloudAlbums(cloudAlbums, tracks, driveAlbums) {
  const driveNames = new Set();
  for (const album of driveAlbums) {
    driveNames.add(nameKey(album.name));
    for (const alias of album.aliases || []) driveNames.add(nameKey(alias));
  }
  const withTracks = new Set(tracks.map((track) => track.albumId));
  return cloudAlbums.filter(
    (album) => withTracks.has(album.id) || !driveNames.has(nameKey(album.name))
  );
}

function ShuffleIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="15"
      height="15"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M3 6h3.2c1.4 0 2.7.7 3.5 1.8l6.6 8.4c.8 1.1 2.1 1.8 3.5 1.8H21" />
      <path d="M21 6h-1.2c-1.4 0-2.7.7-3.5 1.8l-1.1 1.4M3 18h3.2c1.4 0 2.7-.7 3.5-1.8l1.1-1.4" />
      <path d="M18 3l3 3-3 3M18 15l3 3-3 3" />
    </svg>
  );
}

let bootProgressCb = null;
const bootCache = new Map();

// Los elementos de Drive viven en IndexedDB para conservar la duración ya
// medida y sobrevivir sin conexión, pero nunca se envían a Firestore.
async function applyDriveLibrary(manifest, localAlbums, localTracks) {
  if (!manifest) {
    return {
      albums: localAlbums.filter(isDriveItem),
      tracks: localTracks.filter(isDriveItem),
    };
  }
  const stale = staleDriveIds(manifest, localAlbums, localTracks);
  for (const id of stale.albumIds) await removeAlbum(id);
  for (const id of stale.trackIds) await removeTrack(id);
  const merged = mergeDriveLibrary(manifest, localAlbums, localTracks);
  for (const album of merged.albums) await putAlbum(album);
  for (const track of merged.tracks) await putTrack(track);
  return merged;
}

async function syncLibrary(user, progress) {
  const uidKey = user.uid;
  const localAlbums = await getAlbums();
  const localTracks = await getTracks();
  const cloudLocalAlbums = localAlbums.filter((album) => !isDriveItem(album));
  const cloudLocalTracks = localTracks.filter((track) => !isDriveItem(track));
  const manifestPromise = fetchDriveLibrary().catch(() => null);
  let cloud;
  try {
    cloud = await fetchCloudLibrary();
  } catch (err) {
    if (err?.code?.includes('permission-denied')) throw err;
    // sin conexión: se abre con lo que ya está guardado en el dispositivo
    const drive = await applyDriveLibrary(await manifestPromise, localAlbums, localTracks);
    return {
      albums: [...cloudLocalAlbums, ...drive.albums].sort(
        (a, b) => (a.createdAt || 0) - (b.createdAt || 0)
      ),
      tracks: [...cloudLocalTracks, ...drive.tracks].sort(
        (a, b) => (a.addedAt || 0) - (b.addedAt || 0)
      ),
      background: null,
      offline: true,
    };
  }
  const manifest = await manifestPromise;

  // La biblioteca es compartida: lo local de cualquier cuenta es visible.
  // Lo que falte por subir no bloquea el arranque: se envía después.
  let background = null;

  if (!cloud.albums.length && !cloud.tracks.length) {
    if (cloudLocalAlbums.length || cloudLocalTracks.length) {
      // primera sincronización: se conserva lo local y se sube aparte
      background = {
        albums: [...cloudLocalAlbums].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0)),
        tracks: cloudLocalTracks.filter((t) => t.blob),
      };
      progress('Biblioteca lista · sincronizando en la nube…');
    } else {
      progress('Preparando tu biblioteca…');
      const now = Date.now();
      await saveAlbumCloud(uidKey, {
        id: 'builtin-anuel-aa',
        name: 'Anuel AA',
        artist: 'Anuel AA',
        ytUrl: PLAYLIST_URL,
        builtIn: true,
        createdAt: now,
      });
      await saveAlbumCloud(uidKey, {
        id: 'builtin-sencillos',
        name: 'Sencillos',
        artist: '',
        builtIn: true,
        createdAt: now + 1,
      });
      cloud = await fetchCloudLibrary();
    }
  } else {
    const unsyncedAlbums = cloudLocalAlbums.filter((a) => !a.synced);
    const unsyncedTracks = cloudLocalTracks.filter((t) => !t.synced && t.blob);
    if (unsyncedAlbums.length || unsyncedTracks.length) {
      background = { albums: unsyncedAlbums, tracks: unsyncedTracks };
    }
  }

  // completa el link de Spotify en los álbumes propios sin enlace
  for (const album of cloud.albums) {
    if (
      (album.uid || album.ownerUid) === uidKey &&
      album.name.trim().toLowerCase().startsWith('real hasta la muerte') &&
      !album.spotifyUrl
    ) {
      album.spotifyUrl = REAL_HASTA_SPOTIFY;
      await saveAlbumCloud(uidKey, album);
    }
  }

  // reintenta portadas propias que quedaron pendientes en una subida anterior
  const localAlbumById = new Map(localAlbums.map((a) => [a.id, a]));
  for (const album of cloud.albums) {
    const local = localAlbumById.get(album.id);
    if (album.uid === uidKey && !album.coverUrl && local?.coverBlob) {
      try {
        album.coverUrl = await uploadAlbumCover(uidKey, album.id, local.coverBlob);
        await saveAlbumCloud(uidKey, album);
      } catch {
        /* se reintenta en el próximo arranque */
      }
    }
  }

  const { albums: cloudAlbums, tracks: cloudTracks } = mergeCloudLibrary(
    cloud,
    cloudLocalAlbums,
    cloudLocalTracks,
    uidKey
  );
  const stale = staleLocalItems(cloud, cloudLocalAlbums, cloudLocalTracks);
  for (const id of stale.albumIds) await removeAlbum(id);
  for (const id of stale.trackIds) await removeTrack(id);

  // lo local aún sin subir sigue visible mientras la nube se actualiza
  const cloudAlbumIds = new Set(cloudAlbums.map((a) => a.id));
  const cloudTrackIds = new Set(cloudTracks.map((t) => t.id));
  const drive = await applyDriveLibrary(manifest, localAlbums, localTracks);
  const localUnsyncedAlbums = cloudLocalAlbums.filter((a) => !a.synced && !cloudAlbumIds.has(a.id));
  const localUnsyncedTracks = cloudLocalTracks.filter((t) => !t.synced && !cloudTrackIds.has(t.id));
  const visibleCloudAlbums = hideDuplicateCloudAlbums(
    cloudAlbums,
    [...cloudTracks, ...localUnsyncedTracks],
    drive.albums
  );
  const albums = [...visibleCloudAlbums, ...localUnsyncedAlbums, ...drive.albums];
  const tracks = [...cloudTracks, ...localUnsyncedTracks, ...drive.tracks];
  const visibleAlbumIds = new Set(visibleCloudAlbums.map((album) => album.id));
  for (const album of cloudAlbums) {
    if (visibleAlbumIds.has(album.id)) await putAlbum(album);
    else await removeAlbum(album.id);
  }
  for (const track of cloudTracks) await putTrack(track);
  albums.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  tracks.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
  return { albums, tracks, background };
}

function bootForUser(user) {
  if (!bootCache.has(user.uid)) {
    const promise = syncLibrary(user, (text) => bootProgressCb?.(text)).catch((err) => {
      bootCache.delete(user.uid);
      throw err;
    });
    bootCache.set(user.uid, promise);
  }
  return bootCache.get(user.uid);
}

export default function App() {
  const audioRef = useRef(null);
  const fileRef = useRef(null);
  const folderRef = useRef(null);
  const targetAlbumRef = useRef(null);
  const playOnLoadRef = useRef(false);
  const pendingRestoreRef = useRef(null);
  const driveEmbedRef = useRef(null);
  const toastTimer = useRef(null);

  const [albums, setAlbums] = useState([]);
  const [tracks, setTracks] = useState([]);
  const [ready, setReady] = useState(false);
  const [view, setView] = useState({ name: 'home' });
  const [query, setQuery] = useState('');
  const [queue, setQueue] = useState([]);
  const [currentId, setCurrentId] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [shuffle, setShuffle] = useState(false);
  const [repeat, setRepeat] = useState('all');
  const [playerOpen, setPlayerOpen] = useState(false);
  // Canción de Drive cuyo audio no cargó por el proxy: se usa el iframe de Google.
  const [driveEmbedId, setDriveEmbedId] = useState(null);
  const [nextUpId, setNextUpId] = useState(null);
  const [busy, setBusy] = useState('');
  const [toast, setToast] = useState('');
  const [dragging, setDragging] = useState(false);
  const [albumModal, setAlbumModal] = useState(null);
  const [user, setUser] = useState(undefined); // undefined = comprobando sesión
  const [authBusy, setAuthBusy] = useState(false);
  const [authError, setAuthError] = useState('');
  const [bootError, setBootError] = useState('');
  const [bootErrorDetail, setBootErrorDetail] = useState('');
  const [bootText, setBootText] = useState('Preparando…');

  const tracksRef = useRef(tracks);
  const navRef = useRef({});
  useEffect(() => {
    tracksRef.current = tracks;
  }, [tracks]);
  useEffect(() => {
    navRef.current = { queue, currentId, shuffle, repeat, nextUpId };
  }, [queue, currentId, shuffle, repeat, nextUpId]);

  const currentTrack = tracks.find((t) => t.id === currentId) || null;
  const currentAlbum = albums.find((a) => a.id === currentTrack?.albumId) || null;
  const queueTracks = useMemo(
    () => queue.map((id) => tracks.find((t) => t.id === id)).filter(Boolean),
    [queue, tracks]
  );
  const upNext = useMemo(() => {
    if (nextUpId) {
      const forced = tracks.find((t) => t.id === nextUpId);
      if (forced && forced.id !== currentId) return forced;
    }
    if (!currentId || !queue.length || shuffle) return null;
    const idx = queue.indexOf(currentId);
    if (idx === -1) return null;
    const nextId = queue[idx + 1] || (repeat === 'all' ? queue[0] : null);
    if (!nextId || nextId === currentId) return null;
    return tracks.find((t) => t.id === nextId) || null;
  }, [nextUpId, currentId, queue, shuffle, repeat, tracks]);
  const coverUrl =
    useObjectUrl(currentAlbum?.coverBlob) || currentAlbum?.coverUrl || '';
  const albumsById = useMemo(
    () => Object.fromEntries(albums.map((a) => [a.id, a])),
    [albums]
  );
  const supportsFolder = useMemo(
    () => 'webkitdirectory' in document.createElement('input'),
    []
  );

  const notify = useCallback((msg) => {
    setToast(msg);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(''), 3400);
  }, []);

  // Cada cuenta solo puede editar o borrar lo que ella subió.
  const canEditItem = useCallback(
    (item) => !item?.ownerUid || item.ownerUid === user?.uid,
    [user]
  );

  // La nube se actualiza sin bloquear la app: si un archivo falla se
  // mantiene en local y se reintenta en el próximo arranque.
  const startBackgroundPush = useCallback(
    (uidKey, job, isActive = () => true) => {
      if (!job) return;
      setBusy('Sincronizando en la nube…');
      pushLocalLibrary(uidKey, job.albums, job.tracks, (done, total) => {
        if (isActive()) setBusy(`Sincronizando en la nube… ${done}/${total}`);
      })
        .then(async ({ failed, firstError }) => {
          const savedAlbums = await getAlbums();
          const savedTracks = await getTracks();
          if (!isActive()) return;
          savedAlbums.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
          savedTracks.sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0));
          setAlbums(savedAlbums);
          setTracks(savedTracks);
          setQueue((prev) => prev.filter((id) => savedTracks.some((t) => t.id === id)));
          setBusy('');
          if (failed) console.error('Sincronización incompleta:', firstError);
          const reason = storageErrorMessage(firstError);
          notify(
            failed
              ? `${reason || `Sincronización incompleta: ${failed} archivo${failed === 1 ? '' : 's'} pendiente${failed === 1 ? '' : 's'}.`} Se reintentará al abrir la app.`
              : 'Biblioteca sincronizada en la nube.'
          );
        })
        .catch((err) => {
          if (!isActive()) return;
          console.error(err);
          setBusy('');
          notify('Sin conexión: la sincronización se reintentará al abrir la app.');
        });
    },
    [notify]
  );

  useEffect(() => {
    completeGoogleRedirect().catch((err) => {
      setAuthBusy(false);
      setAuthError(authErrorMessage(err));
    });
    const unsub = watchAuth((nextUser) => {
      setUser(nextUser);
      setAuthBusy(false);
      if (nextUser) {
        setAuthError('');
        setBootError('');
        setBootErrorDetail('');
      }
    });
    return unsub;
  }, []);

  useEffect(() => {
    bootProgressCb = setBootText;
    return () => {
      bootProgressCb = null;
    };
  }, []);

  useEffect(() => {
    if (!user) {
      setReady(false);
      setAlbums([]);
      setTracks([]);
      setQueue([]);
      setCurrentId(null);
      setIsPlaying(false);
      audioRef.current?.pause();
      return;
    }
    let alive = true;
    setBootError('');
    setBootErrorDetail('');
    setReady(false);
    bootForUser(user)
      .then(({ albums: savedAlbums, tracks: savedTracks, background, offline }) => {
        if (!alive) return;
        setAlbums(savedAlbums);
        setTracks(savedTracks);
        setReady(true);
        if (offline) notify('Sin conexión: mostrando la biblioteca guardada en este dispositivo.');
        if (background && (background.albums.length || background.tracks.length)) {
          startBackgroundPush(user.uid, background, () => alive);
        }
        try {
          const saved = JSON.parse(localStorage.getItem('onda-session') || 'null');
          if (!saved) return;
          if (typeof saved.volume === 'number') setVolume(saved.volume);
          if (saved.repeat in REPEAT_CYCLE) setRepeat(saved.repeat);
          if (typeof saved.shuffle === 'boolean') setShuffle(saved.shuffle);
          if (saved.trackId && savedTracks.some((t) => t.id === saved.trackId)) {
            const savedQueue = Array.isArray(saved.queue)
              ? saved.queue.filter((id) => savedTracks.some((t) => t.id === id))
              : [];
            setQueue(savedQueue.length ? savedQueue : savedTracks.map((t) => t.id));
            pendingRestoreRef.current = { trackId: saved.trackId, time: Number(saved.time) || 0 };
            setCurrentId(saved.trackId);
          }
        } catch {
          /* sesión corrupta: se ignora */
        }
      })
      .catch((err) => {
        if (!alive) return;
        console.error(err);
        setBootError(
          err?.code?.includes('permission-denied')
            ? authErrorMessage(err)
            : 'No se pudo cargar la biblioteca. Revisa tu conexión e intenta de nuevo.'
        );
        const detail = err?.code || err?.message || '';
        setBootErrorDetail(typeof detail === 'string' ? detail.slice(0, 160) : '');
      });
    return () => {
      alive = false;
    };
  }, [user, startBackgroundPush, notify]);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const handleSignIn = useCallback(async (email, password) => {
    setAuthBusy(true);
    setAuthError('');
    try {
      await signInUser(email, password);
    } catch (err) {
      setAuthError(authErrorMessage(err));
      setAuthBusy(false);
    }
  }, []);

  const handleGoogle = useCallback(async () => {
    setAuthBusy(true);
    setAuthError('');
    try {
      // devuelve null si el navegador tuvo que usar redirección (iPhone)
      await signInWithGoogle();
    } catch (err) {
      setAuthError(authErrorMessage(err));
      setAuthBusy(false);
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    if (!confirm('¿Cerrar sesión? Tu biblioteca seguirá guardada en la nube.')) return;
    bootCache.clear();
    audioRef.current?.pause();
    await signOutUser();
  }, []);

  const refreshingRef = useRef(false);
  const refreshLibrary = useCallback(async () => {
    if (!user || !ready || refreshingRef.current) return;
    refreshingRef.current = true;
    try {
      const [cloud, manifest, localAlbums, localTracks] = await Promise.all([
        fetchCloudLibrary(),
        fetchDriveLibrary().catch(() => null),
        getAlbums(),
        getTracks(),
      ]);
      const cloudLocalAlbums = localAlbums.filter((album) => !isDriveItem(album));
      const cloudLocalTracks = localTracks.filter((track) => !isDriveItem(track));
      const stale = staleLocalItems(cloud, cloudLocalAlbums, cloudLocalTracks);
      for (const id of stale.albumIds) await removeAlbum(id);
      for (const id of stale.trackIds) await removeTrack(id);
      const { albums: mergedAlbums, tracks: mergedTracks } = mergeCloudLibrary(
        cloud,
        cloudLocalAlbums,
        cloudLocalTracks,
        user.uid
      );
      const cloudAlbumIds = new Set(mergedAlbums.map((a) => a.id));
      const cloudTrackIds = new Set(mergedTracks.map((t) => t.id));
      const drive = await applyDriveLibrary(manifest, localAlbums, localTracks);
      const localUnsyncedAlbums = cloudLocalAlbums.filter(
        (a) => !a.synced && !cloudAlbumIds.has(a.id)
      );
      const localUnsyncedTracks = cloudLocalTracks.filter(
        (t) => !t.synced && !cloudTrackIds.has(t.id)
      );
      const visibleAlbums = hideDuplicateCloudAlbums(
        mergedAlbums,
        [...mergedTracks, ...localUnsyncedTracks],
        drive.albums
      );
      const nextAlbums = [...visibleAlbums, ...localUnsyncedAlbums, ...drive.albums].sort(
        (a, b) => (a.createdAt || 0) - (b.createdAt || 0)
      );
      const nextTracks = [...mergedTracks, ...localUnsyncedTracks, ...drive.tracks].sort(
        (a, b) => (a.addedAt || 0) - (b.addedAt || 0)
      );
      const visibleAlbumIds = new Set(visibleAlbums.map((album) => album.id));
      for (const album of mergedAlbums) {
        if (visibleAlbumIds.has(album.id)) await putAlbum(album);
        else await removeAlbum(album.id);
      }
      for (const track of mergedTracks) await putTrack(track);
      setAlbums(nextAlbums);
      setTracks(nextTracks);
      setQueue((prev) => prev.filter((id) => nextTracks.some((t) => t.id === id)));
      if (navRef.current.currentId && !nextTracks.some((t) => t.id === navRef.current.currentId)) {
        audioRef.current?.pause();
        setCurrentId(null);
        setIsPlaying(false);
      }
    } catch {
      /* sin conexión: se conserva lo local */
    } finally {
      refreshingRef.current = false;
    }
  }, [user, ready]);

  useEffect(() => {
    if (!ready) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshLibrary();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [ready, refreshLibrary]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !currentId) return;
    const track = tracksRef.current.find((t) => t.id === currentId);
    if (!track) return;
    let cancelled = false;
    let objectUrl = '';

    const start = (blob) => {
      if (cancelled) return;
      objectUrl = URL.createObjectURL(blob);
      audio.src = objectUrl;
      setTime(0);
      setDuration(track.duration || 0);
      audio.load();
      if (playOnLoadRef.current) {
        playOnLoadRef.current = false;
        audio.play().catch(() => {});
      }
    };

    if (track.blob) {
      start(track.blob);
    } else if (track.driveId && DRIVE_STREAM_BASE && driveEmbedId !== track.id) {
      // Audio de Drive por el proxy propio: reproduce la canción completa con
      // el reproductor de ONDA (Range, búsqueda y avance automático).
      audio.src = driveStreamUrl(track.driveId);
      setTime(0);
      setDuration(track.duration || 0);
      audio.load();
      if (playOnLoadRef.current) {
        playOnLoadRef.current = false;
        audio.play().catch(() => {});
      }
    } else if (track.driveId) {
      // Sin proxy (o si el archivo falló): Google bloquea el audio directo, así
      // que se usa su reproductor incrustado dentro del reproductor ampliado.
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      setTime(0);
      setDuration(0);
      setIsPlaying(false);
      pendingRestoreRef.current = null;
      if (playOnLoadRef.current) {
        playOnLoadRef.current = false;
        setPlayerOpen(true);
      }
    } else if (user) {
      setBusy('Descargando canción…');
      downloadTrackAudio(track.ownerUid || user.uid, track.id)
        .then(async (blob) => {
          if (cancelled) return;
          setBusy('');
          await putTrack({ ...track, blob });
          setTracks((prev) => prev.map((t) => (t.id === track.id ? { ...t, blob } : t)));
          start(blob);
        })
        .catch(() => {
          if (cancelled) return;
          setBusy('');
          playOnLoadRef.current = false;
          setIsPlaying(false);
          notify('No se pudo descargar la canción. Revisa tu conexión.');
        });
    }

    return () => {
      cancelled = true;
      audio.pause();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [currentId, user, notify, driveEmbedId]);

  useEffect(() => {
    if (audioRef.current) audioRef.current.volume = volume;
  }, [volume]);

  useEffect(() => {
    driveEmbedRef.current = driveEmbedId;
  }, [driveEmbedId]);

  const toggle = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    const { currentId: cid, queue: currentQueue } = navRef.current;
    if (!cid) {
      if (currentQueue.length) {
        playOnLoadRef.current = true;
        setCurrentId(currentQueue[0]);
      }
      return;
    }
    const track = tracksRef.current.find((t) => t.id === cid);
    if (track?.driveId && (!DRIVE_STREAM_BASE || driveEmbedRef.current === track.id)) {
      // El play/pausa vive dentro del reproductor de Google: se abre para usarlo.
      setPlayerOpen(true);
      return;
    }
    if (audio.paused) audio.play().catch(() => {});
    else audio.pause();
  }, []);

  const next = useCallback((auto = false) => {
    const audio = audioRef.current;
    const {
      queue: currentQueue,
      currentId: cid,
      shuffle: sh,
      repeat: rp,
      nextUpId: forcedId,
    } = navRef.current;
    if (!audio || !currentQueue.length) return;
    // una canción elegida a mano ("sonará después") tiene prioridad
    if (forcedId) {
      setNextUpId(null);
      if (forcedId !== cid && currentQueue.includes(forcedId)) {
        playOnLoadRef.current = true;
        setCurrentId(forcedId);
        return;
      }
    }
    if (rp === 'one' && auto) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    const idx = Math.max(0, currentQueue.indexOf(cid));
    let target;
    if (sh && currentQueue.length > 1) {
      do {
        target = currentQueue[Math.floor(Math.random() * currentQueue.length)];
      } while (target === cid);
    } else {
      let nextIdx = idx + 1;
      if (nextIdx >= currentQueue.length) {
        if (rp === 'off' && auto) {
          setIsPlaying(false);
          return;
        }
        nextIdx = 0;
      }
      target = currentQueue[nextIdx];
    }
    if (target === cid) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    playOnLoadRef.current = true;
    setCurrentId(target);
  }, []);

  const prev = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setTime(0);
      return;
    }
    const { queue: currentQueue, currentId: cid } = navRef.current;
    if (!audio || !currentQueue.length) return;
    const idx = Math.max(0, currentQueue.indexOf(cid));
    const target = idx <= 0 ? currentQueue[currentQueue.length - 1] : currentQueue[idx - 1];
    if (target === cid) {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    playOnLoadRef.current = true;
    setCurrentId(target);
  }, []);

  const seek = useCallback((value) => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.currentTime = value;
    setTime(value);
  }, []);

  const playTrack = useCallback((track, queueIds) => {
    const audio = audioRef.current;
    if (navRef.current.currentId === track.id) {
      if (track.driveId && (!DRIVE_STREAM_BASE || driveEmbedRef.current === track.id)) {
        setPlayerOpen(true);
        return;
      }
      audio?.play().catch(() => {});
      return;
    }
    setNextUpId(null);
    setQueue(queueIds && queueIds.length ? queueIds : [track.id]);
    playOnLoadRef.current = true;
    setCurrentId(track.id);
  }, []);

  const playShuffled = useCallback(
    (list) => {
      const pool = (list || []).filter((t) => t?.id);
      if (!pool.length) return;
      const ids = pool.map((t) => t.id);
      setShuffle(true);
      playTrack(pool[Math.floor(Math.random() * pool.length)], ids);
      notify('Aleatorio activado');
    },
    [playTrack, notify]
  );

  const playFromLibrary = useCallback(
    (trackId) => {
      const track = tracksRef.current.find((t) => t.id === trackId);
      if (!track) return;
      const ids = [...tracksRef.current]
        .sort((a, b) => (a.addedAt || 0) - (b.addedAt || 0))
        .map((t) => t.id);
      playTrack(track, ids);
    },
    [playTrack]
  );

  const playFromQueue = useCallback(
    (trackId) => {
      const track = tracksRef.current.find((t) => t.id === trackId);
      if (!track) return;
      playTrack(track, navRef.current.queue);
    },
    [playTrack]
  );

  const playNextInQueue = useCallback(
    (trackId) => {
      if (!trackId) return;
      const { currentId: cid } = navRef.current;
      setQueue((prev) => {
        const base = prev.filter((id) => id !== trackId);
        if (!cid) return [...base, trackId];
        const idx = base.indexOf(cid);
        if (idx === -1) return [cid, ...base, trackId];
        base.splice(idx + 1, 0, trackId);
        return base;
      });
      setNextUpId(trackId);
      const title = tracksRef.current.find((t) => t.id === trackId)?.title;
      notify(title ? `“${title}” sonará a continuación` : 'Se agregó a la cola');
    },
    [notify]
  );

  const expandPlayer = useCallback(() => setPlayerOpen(true), []);
  const collapsePlayer = useCallback(() => setPlayerOpen(false), []);

  const openAlbumFromPlayer = useCallback((albumId) => {
    if (!albumId) return;
    setPlayerOpen(false);
    setQuery('');
    setView({ name: 'album', id: albumId });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const onLoadedMetadata = (e) => {
    const audio = e.target;
    const dur = isFinite(audio.duration) ? audio.duration : 0;
    if (dur) setDuration(dur);
    const track = tracksRef.current.find((t) => t.id === navRef.current.currentId);
    if (track?.driveId && dur && Math.abs((Number(track.duration) || 0) - dur) > 1) {
      // La duración de Drive se mide una vez y queda guardada en el dispositivo.
      putTrack({ ...track, duration: dur }).catch(() => {});
      setTracks((prev) => prev.map((t) => (t.id === track.id ? { ...t, duration: dur } : t)));
    }
    const pending = pendingRestoreRef.current;
    if (pending && pending.trackId === navRef.current.currentId) {
      pendingRestoreRef.current = null;
      if (pending.time > 0 && (!dur || pending.time < dur - 0.5)) {
        audio.currentTime = pending.time;
        setTime(pending.time);
      }
    }
    if ('mediaSession' in navigator && dur > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration: dur,
          playbackRate: 1,
          position: Math.min(audio.currentTime, dur),
        });
      } catch {
        /* navegador sin soporte */
      }
    }
  };

  const onAudioError = () => {
    if (!audioRef.current?.getAttribute('src')) return;
    const track = tracksRef.current.find((t) => t.id === navRef.current.currentId);
    if (!track?.driveId || driveEmbedRef.current === track.id) return;
    setDriveEmbedId(track.id);
    setIsPlaying(false);
    setPlayerOpen(true);
  };

  const onTimeUpdate = (e) => {
    const audio = e.target;
    setTime(audio.currentTime);
    if ('mediaSession' in navigator && isFinite(audio.duration) && audio.duration > 0) {
      try {
        navigator.mediaSession.setPositionState({
          duration: audio.duration,
          playbackRate: audio.playbackRate || 1,
          position: Math.min(audio.currentTime, audio.duration),
        });
      } catch {
        /* navegador sin soporte */
      }
    }
  };

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    if (!currentTrack) {
      try {
        navigator.mediaSession.metadata = null;
      } catch {
        /* noop */
      }
      return;
    }
    const artwork = [];
    if (coverUrl) artwork.push({ src: coverUrl, sizes: '512x512' });
    artwork.push({
      src: new URL('icon-512.png', document.baseURI).href,
      sizes: '512x512',
      type: 'image/png',
    });
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist || currentAlbum?.artist || 'ONDA',
        album: currentAlbum?.name || '',
        artwork,
      });
    } catch {
      /* noop */
    }
    const set = (action, fn) => {
      try {
        navigator.mediaSession.setActionHandler(action, fn);
      } catch {
        /* acción no soportada */
      }
    };
    set('play', () => toggle());
    set('pause', () => audioRef.current?.pause());
    set('previoustrack', () => prev());
    set('nexttrack', () => next(false));
    set('seekto', (details) => {
      if (details && typeof details.seekTime === 'number') seek(details.seekTime);
    });
    set('seekbackward', (details) =>
      seek(Math.max(0, (audioRef.current?.currentTime || 0) - (details?.seekOffset || 10)))
    );
    set('seekforward', (details) =>
      seek((audioRef.current?.currentTime || 0) + (details?.seekOffset || 10))
    );
  }, [currentTrack, currentAlbum, coverUrl, toggle, prev, next, seek]);

  useEffect(() => {
    if (!('mediaSession' in navigator)) return;
    try {
      navigator.mediaSession.playbackState = !currentTrack
        ? 'none'
        : isPlaying
          ? 'playing'
          : 'paused';
    } catch {
      /* noop */
    }
  }, [isPlaying, currentTrack]);

  useEffect(() => {
    if (!ready) return;
    const save = () => {
      const audio = audioRef.current;
      try {
        localStorage.setItem(
          'onda-session',
          JSON.stringify({
            trackId: currentId,
            time: audio ? audio.currentTime : 0,
            volume,
            repeat,
            shuffle,
            queue,
          })
        );
      } catch {
        /* almacenamiento lleno */
      }
    };
    save();
    const id = setInterval(save, 3000);
    window.addEventListener('pagehide', save);
    return () => {
      clearInterval(id);
      window.removeEventListener('pagehide', save);
      save();
    };
  }, [ready, currentId, volume, repeat, shuffle, queue]);

  const defaultAlbumId = useCallback(
    () =>
      (
        albums.find((a) => !isDriveItem(a) && a.name === 'Sencillos') ||
        albums.find((a) => !isDriveItem(a)) ||
        albums[0] ||
        {}
      ).id,
    [albums]
  );

  const openPicker = useCallback(
    (albumId) => {
      const target = albumId || (view.name === 'album' ? view.id : defaultAlbumId());
      if (isDriveItem(albums.find((a) => a.id === target))) {
        notify('Ese álbum viene de Google Drive. Agrega las canciones en la carpeta de Drive.');
        return;
      }
      targetAlbumRef.current = target;
      if (fileRef.current) {
        fileRef.current.value = '';
        fileRef.current.click();
      }
    },
    [view, defaultAlbumId, albums, notify]
  );

  const handleFiles = useCallback(
    async (fileList, albumId) => {
      if (!albumId) {
        notify('Crea un álbum primero');
        return;
      }
      const album = albums.find((a) => a.id === albumId);
      if (isDriveItem(album)) {
        notify('Ese álbum viene de Google Drive. Agrega las canciones desde la carpeta de Drive.');
        return;
      }
      if (!user) return;
      const raw = Array.from(fileList || []).filter(isAudioFile);
      if (!raw.length) {
        notify('Esos archivos no son de audio');
        return;
      }
      const existing = new Set(
        tracksRef.current.filter((t) => t.albumId === albumId).map((t) => t.fileName)
      );
      const files = [];
      let skipped = 0;
      for (const file of raw) {
        if (existing.has(file.name)) {
          skipped += 1;
          continue;
        }
        existing.add(file.name);
        files.push(normalizeAudioFile(file));
      }
      if (!files.length) {
        notify('Esas canciones ya están en el álbum');
        return;
      }
      setBusy(`Agregando ${files.length} ${files.length === 1 ? 'canción' : 'canciones'}…`);
      const added = [];
      for (const file of files) {
        const { artist, title } = parseFileName(file.name);
        const dur = await readDuration(file);
        const track = {
          id: uid(),
          albumId,
          title: title || file.name,
          artist: artist || album?.artist || '',
          duration: dur,
          blob: file,
          fileName: file.name,
          addedAt: Date.now(),
          synced: false,
          ownerUid: user.uid,
        };
        await putTrack(track);
        added.push(track);
      }
      setTracks((prev) => [...prev, ...added]);

      let pending = 0;
      let firstNameError = null;
      for (let i = 0; i < added.length; i += 1) {
        const track = added[i];
        setBusy(`Subiendo a la nube… ${i + 1}/${added.length}`);
        try {
          await uploadTrackAudio(user.uid, track.id, track.blob);
          await saveTrackCloud(user.uid, track);
          const synced = { ...track, synced: true };
          await putTrack(synced);
          setTracks((prev) => prev.map((t) => (t.id === track.id ? synced : t)));
        } catch (err) {
          pending += 1;
          firstNameError = firstNameError || err;
        }
      }
      setBusy('');
      const base =
        added.length === 1 ? `“${added[0].title}” agregada` : `${added.length} canciones agregadas`;
      const notes = [];
      if (skipped) notes.push(`${skipped} ya estaba${skipped === 1 ? '' : 'n'}`);
      if (pending) {
        console.error('Subida incompleta:', firstNameError);
        notes.push(
          storageErrorMessage(firstNameError) ||
            `${pending} sin subir (revisa tu conexión)`
        );
      }
      notify(notes.length ? `${base} · ${notes.join(' · ')}` : base);
    },
    [albums, notify, user]
  );

  const uploadTarget = useCallback(
    () => targetAlbumRef.current || (view.name === 'album' ? view.id : defaultAlbumId()),
    [view, defaultAlbumId]
  );

  const onFileInput = (e) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    const target = uploadTarget();
    e.target.value = '';
    if (files.length) handleFiles(files, target);
  };

  const onFolderInput = (e) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    const target = uploadTarget();
    e.target.value = '';
    if (files.length) handleFiles(files, target);
  };

  const openFolderPicker = useCallback(
    (albumId) => {
      targetAlbumRef.current = albumId || uploadTarget();
      if (folderRef.current) {
        folderRef.current.value = '';
        folderRef.current.click();
      }
    },
    [uploadTarget]
  );

  const createAlbum = async (data) => {
    if (!user) return;
    const album = {
      id: uid(),
      name: data.name,
      artist: data.artist,
      ytUrl: data.ytUrl || '',
      spotifyUrl: data.spotifyUrl || '',
      coverUrl: data.coverUrl || '',
      coverBlob: data.coverBlob || null,
      createdAt: Date.now(),
      synced: false,
      ownerUid: user.uid,
    };
    await putAlbum(album);
    setAlbums((prev) => [...prev, album]);
    setAlbumModal(null);
    setView({ name: 'album', id: album.id });
    try {
      let coverUrl = album.coverUrl;
      if (album.coverBlob) {
        try {
          coverUrl = await uploadAlbumCover(user.uid, album.id, album.coverBlob);
        } catch {
          /* sin portada remota: se sube al siguiente arranque */
        }
      }
      const synced = { ...album, coverUrl, synced: true };
      await saveAlbumCloud(user.uid, synced);
      await putAlbum(synced);
      setAlbums((prev) => prev.map((a) => (a.id === album.id ? synced : a)));
      notify('Álbum creado');
    } catch {
      notify('Álbum creado · quedó pendiente de subir a la nube');
    }
  };

  const saveAlbumEdits = async (album, data) => {
    if (!user) return;
    const updated = {
      ...album,
      name: data.name,
      artist: data.artist,
      ytUrl: data.ytUrl || '',
      spotifyUrl: data.spotifyUrl || '',
      ...(data.coverUrl ? { coverUrl: data.coverUrl } : {}),
      ...(data.coverBlob ? { coverBlob: data.coverBlob } : {}),
    };
    await putAlbum(updated);
    setAlbums((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
    setAlbumModal(null);
    try {
      let coverUrl = updated.coverUrl || '';
      if (data.coverBlob) {
        try {
          coverUrl = await uploadAlbumCover(user.uid, updated.id, data.coverBlob);
        } catch {
          /* sin portada remota: se sube al siguiente arranque */
        }
      }
      const synced = { ...updated, coverUrl, synced: true };
      await saveAlbumCloud(user.uid, synced);
      await putAlbum(synced);
      setAlbums((prev) => prev.map((a) => (a.id === updated.id ? synced : a)));
      notify('Álbum actualizado');
    } catch {
      notify('Álbum actualizado · quedó pendiente de subir a la nube');
    }
  };

  const saveLyrics = async (track, text) => {
    const lyrics = String(text || '').replace(/\r\n/g, '\n').trim();
    const updated = { ...track, lyrics };
    await putTrack(updated);
    setTracks((prev) => prev.map((t) => (t.id === updated.id ? updated : t)));
    if (!track.synced || !user) {
      notify('Letra guardada');
      return;
    }
    try {
      await saveTrackCloud(track.ownerUid || user.uid, updated);
      notify('Letra guardada');
    } catch {
      notify('Letra guardada en este dispositivo; no se pudo subir a la nube.');
    }
  };

  const deleteTrackFlow = async (track) => {
    if (track.ownerUid && track.ownerUid !== user?.uid) {
      notify('Solo la cuenta que subió esta canción puede eliminarla.');
      return;
    }
    if (!confirm(`¿Eliminar “${track.title}” de tu biblioteca?`)) return;
    if (user && track.synced) {
      setBusy('Eliminando…');
      try {
        await deleteTrackCloud(track.ownerUid || user.uid, track.id);
      } catch {
        setBusy('');
        notify('No se pudo eliminar en la nube. Revisa tu conexión e intenta de nuevo.');
        return;
      }
      setBusy('');
    }
    await removeTrack(track.id);
    setTracks((prev) => prev.filter((t) => t.id !== track.id));
    setQueue((prev) => prev.filter((id) => id !== track.id));
    if (navRef.current.currentId === track.id) {
      audioRef.current?.pause();
      setCurrentId(null);
      setIsPlaying(false);
    }
    notify('Canción eliminada');
  };

  const deleteAlbumFlow = async (album) => {
    if (album.ownerUid && album.ownerUid !== user?.uid) {
      notify('Solo la cuenta que creó este álbum puede eliminarlo.');
      return;
    }
    if (!confirm(`¿Eliminar el álbum “${album.name}” y sus canciones?`)) return;
    const ids = tracks.filter((t) => t.albumId === album.id).map((t) => t.id);
    if (user) {
      setBusy('Eliminando…');
      try {
        for (const track of tracks.filter((t) => t.albumId === album.id)) {
          if (!track.synced) continue;
          if ((track.ownerUid || user.uid) !== user.uid) continue;
          await deleteTrackCloud(track.ownerUid || user.uid, track.id);
        }
        if (album.synced) await deleteAlbumCloud(album.ownerUid || user.uid, album.id);
      } catch {
        setBusy('');
        notify('No se pudo eliminar en la nube. Revisa tu conexión e intenta de nuevo.');
        return;
      }
      setBusy('');
    }
    for (const id of ids) await removeTrack(id);
    await removeAlbum(album.id);
    setTracks((prev) => prev.filter((t) => t.albumId !== album.id));
    setAlbums((prev) => prev.filter((a) => a.id !== album.id));
    setQueue((prev) => prev.filter((id) => !ids.includes(id)));
    if (ids.includes(navRef.current.currentId)) {
      audioRef.current?.pause();
      setCurrentId(null);
      setIsPlaying(false);
    }
    setView({ name: 'home' });
    notify('Álbum eliminado');
  };

  const q = query.trim().toLowerCase();
  const results = useMemo(() => {
    if (!q) return [];
    return tracks
      .filter((t) => {
        const album = albumsById[t.albumId];
        return [t.title, t.artist, album?.name].some(
          (value) => value && value.toLowerCase().includes(q)
        );
      })
      .sort((a, b) => a.addedAt - b.addedAt);
  }, [q, tracks, albumsById]);

  const sortedTracks = useMemo(
    () => [...tracks].sort((a, b) => a.addedAt - b.addedAt),
    [tracks]
  );
  const songsView = q ? results : sortedTracks;
  const albumView = view.name === 'album' ? albumsById[view.id] : null;
  const albumTracks = albumView
    ? tracks.filter((t) => t.albumId === albumView.id).sort((a, b) => a.addedAt - b.addedAt)
    : [];
  const albumFiltered = q
    ? albumTracks.filter((t) => t.title.toLowerCase().includes(q) || (t.artist || '').toLowerCase().includes(q))
    : albumTracks;
  const lyricsTrack = view.name === 'lyrics' ? tracks.find((t) => t.id === view.id) : null;
  const lyricsAlbum = lyricsTrack ? albumsById[lyricsTrack.albumId] : null;

  if (user === undefined) {
    return (
      <div className="splash">
        <span className="splash-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="26" height="26">
            <path
              d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
            />
          </svg>
        </span>
        <p>Comprobando sesión…</p>
      </div>
    );
  }

  if (!user) {
    return <Login onSignIn={handleSignIn} onGoogle={handleGoogle} error={authError} busy={authBusy} />;
  }

  if (bootError) {
    return (
      <div className="splash">
        <h1>ONDA</h1>
        <p>{bootError}</p>
        {user?.email && (
          <p className="splash-mail">Cuenta conectada: {user.email}</p>
        )}
        {bootErrorDetail && <p className="splash-detail">{bootErrorDetail}</p>}
        <div className="splash-actions">
          <button className="btn btn-primary" onClick={() => window.location.reload()}>
            Reintentar
          </button>
          <button className="btn btn-ghost" onClick={handleSignOut}>
            Usar otra cuenta
          </button>
        </div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="splash">
        <span className="splash-mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="26" height="26">
            <path
              d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"
              stroke="currentColor"
              strokeWidth="2.3"
              strokeLinecap="round"
            />
          </svg>
        </span>
        <p>{bootText}</p>
      </div>
    );
  }

  return (
    <div className="app">
      <audio
        ref={audioRef}
        preload="metadata"
        onPlay={() => setIsPlaying(true)}
        onPause={() => setIsPlaying(false)}
        onEnded={() => next(true)}
        onLoadedMetadata={onLoadedMetadata}
        onTimeUpdate={onTimeUpdate}
        onError={onAudioError}
      />

      <header className="topbar">
        <button
          className="brand"
          onClick={() => {
            setView({ name: 'home' });
            setQuery('');
          }}
          aria-label="Inicio"
        >
          <span className="brand-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18">
              <path
                d="M4 10v4M8 6v12M12 3v18M16 7v10M20 10v4"
                stroke="currentColor"
                strokeWidth="2.3"
                strokeLinecap="round"
              />
            </svg>
          </span>
          <span className="brand-name">ONDA</span>
        </button>

        <div className="search">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" stroke="currentColor" strokeWidth="2" fill="none" />
            <path d="m16 16 4 4" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Buscar canciones, artistas…"
            aria-label="Buscar"
          />
        </div>

        <button className="add-btn" onClick={() => openPicker()}>
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
            <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          </svg>
          <span>Agregar</span>
        </button>

        <button
          className="user-btn"
          title={user?.email || ''}
          aria-label={`Cerrar sesión de ${user?.email || ''}`}
          onClick={handleSignOut}
        >
          {(user?.email || '?').charAt(0).toUpperCase()}
        </button>

        <input
          ref={fileRef}
          type="file"
          accept="audio/*,.mp3,.m4a,.aac,.wav,.ogg,.flac,.opus,.mpeg"
          multiple
          hidden
          onChange={onFileInput}
        />
        <input
          ref={folderRef}
          type="file"
          multiple
          webkitdirectory=""
          directory=""
          hidden
          onChange={onFolderInput}
        />
      </header>

      <main>
        {view.name === 'home' &&
          (q ? (
            <section>
              <div className="section-head">
                <h2>Resultados</h2>
                <span className="section-note">
                  {results.length} {results.length === 1 ? 'canción' : 'canciones'}
                </span>
              </div>
              {results.length ? (
                <TrackList
                  tracks={results}
                  albumsById={albumsById}
                  currentId={currentId}
                  isPlaying={isPlaying}
                  showAlbum
                  onPlay={(t) => playTrack(t, results.map((x) => x.id))}
                  onLyrics={(t) => setView({ name: 'lyrics', id: t.id })}
                  onDelete={deleteTrackFlow}
                  canDelete={canEditItem}
                />
              ) : (
                <div className="empty">
                  <h3>Nada encontrado</h3>
                  <p>Prueba con otro nombre o sube más música.</p>
                </div>
              )}
            </section>
          ) : (
            <>
              <section className="hero">
                <h1 className="hero-title">
                  Tu música.
                  <br />
                  <span>Sin anuncios.</span>
                </h1>
                <p className="hero-sub">
                  Sube tus canciones y escúchalas cuando quieras — incluso con la pantalla apagada,
                  con los controles en la pantalla de bloqueo.
                </p>
                <div className="hero-actions">
                  <button className="btn btn-primary" onClick={() => openPicker()}>
                    Agregar música
                  </button>
                  <button className="btn btn-ghost" onClick={() => setView({ name: 'songs' })}>
                    Ver canciones ({tracks.length})
                  </button>
                </div>
                <ul className="hero-features">
                  <li>Sin anuncios</li>
                  <li>Pantalla apagada</li>
                  <li>Solo tuyo</li>
                </ul>
              </section>

              <section>
                <div className="section-head">
                  <h2>Álbumes</h2>
                  <button className="text-btn" onClick={() => setAlbumModal('new')}>
                    + Nuevo álbum
                  </button>
                </div>
                <div className="album-grid">
                  {albums.map((album) => {
                    const count = tracks.filter((t) => t.albumId === album.id).length;
                    return (
                      <button
                        key={album.id}
                        className="album-card"
                        onClick={() => setView({ name: 'album', id: album.id })}
                      >
                        <AlbumCover album={album} />
                        <div className="album-name">{album.name}</div>
                        <div className="album-meta">
                          {count} {count === 1 ? 'canción' : 'canciones'}
                          {isDriveItem(album) ? ' · Drive' : ''}
                        </div>
                      </button>
                    );
                  })}
                  <button className="new-album" onClick={() => setAlbumModal('new')}>
                    <span className="plus">+</span>
                    <span>Nuevo álbum</span>
                  </button>
                  <button className="new-album" onClick={() => setAlbumModal('new-spotify')}>
                    <span className="plus">♫</span>
                    <span>Desde Spotify</span>
                  </button>
                </div>
              </section>
            </>
          ))}

        {view.name === 'album' &&
          (albumView ? (
            <section>
              <button className="back-btn" onClick={() => setView({ name: 'home' })}>
                ← Biblioteca
              </button>

              <div className="album-head">
                <AlbumCover album={albumView} className="cover-lg" />
                <div className="album-info">
                  <div className="album-kicker">
                    {isDriveItem(albumView) ? 'Álbum · Google Drive' : 'Álbum'}
                  </div>
                  <h1>{albumView.name}</h1>
                  <p className="album-meta-line">
                    {albumView.artist || 'Varios artistas'} · {albumTracks.length}{' '}
                    {albumTracks.length === 1 ? 'canción' : 'canciones'} ·{' '}
                    {fmtTotal(albumTracks.reduce((sum, t) => sum + (t.duration || 0), 0))}
                  </p>
                  <div className="album-actions">
                    <button
                      className="btn btn-primary"
                      disabled={!albumFiltered.length}
                      onClick={() =>
                        playTrack(
                          albumFiltered[0],
                          albumFiltered.map((t) => t.id)
                        )
                      }
                    >
                      ▶ Reproducir
                    </button>
                    <button
                      className={`btn btn-ghost ${shuffle ? 'active' : ''}`}
                      disabled={!albumFiltered.length}
                      onClick={() => playShuffled(albumFiltered)}
                      title="Reproducir este álbum en orden aleatorio"
                    >
                      <ShuffleIcon />
                      Aleatorio
                    </button>
                    {albumView.spotifyUrl && (
                      <a
                        className="btn btn-ghost"
                        href={albumView.spotifyUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Spotify ↗
                      </a>
                    )}
                    {albumView.ytUrl && (
                      <a
                        className="btn btn-ghost"
                        href={albumView.ytUrl}
                        target="_blank"
                        rel="noreferrer"
                      >
                        Playlist en YouTube ↗
                      </a>
                    )}
                    {canEditItem(albumView) && (
                      <button className="btn btn-ghost" onClick={() => setAlbumModal(albumView)}>
                        Editar
                      </button>
                    )}
                    {canEditItem(albumView) && !albumView.builtIn && (
                      <button className="btn btn-danger" onClick={() => deleteAlbumFlow(albumView)}>
                        Eliminar álbum
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {!isDriveItem(albumView) && (
                <>
                  <div
                    className={`dropzone ${dragging ? 'drag' : ''}`}
                    onClick={() => openPicker(albumView.id)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragging(true);
                    }}
                    onDragLeave={() => setDragging(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragging(false);
                      handleFiles(e.dataTransfer.files, albumView.id);
                    }}
                  >
                    <span className="dz-icon" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="20" height="20">
                        <path
                          d="M12 16V4m0 0L7 9m5-5 5 5M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                      </svg>
                    </span>
                    <span>
                      <b>Arrastra tus archivos</b> o toca para elegir · MP3, M4A, WAV…
                    </span>
                  </div>

                  {supportsFolder && (
                    <div className="folder-hint">
                      <button className="folder-btn" onClick={() => openFolderPicker(albumView.id)}>
                        <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
                          <path
                            d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="1.8"
                            strokeLinejoin="round"
                          />
                        </svg>
                        Importar una carpeta completa de una vez
                      </button>
                    </div>
                  )}
                </>
              )}

              <div className="section-head">
                <h2>Canciones</h2>
              </div>

              {albumFiltered.length ? (
                <TrackList
                  tracks={albumFiltered}
                  albumsById={albumsById}
                  currentId={currentId}
                  isPlaying={isPlaying}
                  onPlay={(t) => playTrack(t, albumFiltered.map((x) => x.id))}
                  onLyrics={(t) => setView({ name: 'lyrics', id: t.id })}
                  onDelete={deleteTrackFlow}
                  canDelete={canEditItem}
                />
              ) : (
                <div className="empty">
                  <h3>Este álbum está vacío</h3>
                  <p>
                    {isDriveItem(albumView)
                      ? 'Todavía no hay canciones en esta carpeta de Google Drive.'
                      : 'Sube tus archivos de audio para empezar a escucharlo aquí.'}
                  </p>
                </div>
              )}
            </section>
          ) : (
            <div className="empty">
              <h3>Álbum no encontrado</h3>
              <button className="btn btn-ghost" onClick={() => setView({ name: 'home' })}>
                Volver a la biblioteca
              </button>
            </div>
          ))}

        {view.name === 'lyrics' &&
          (lyricsTrack ? (
            <LyricsView
              track={lyricsTrack}
              album={lyricsAlbum}
              canEdit={canEditItem(lyricsTrack)}
              onSave={(text) => saveLyrics(lyricsTrack, text)}
              onBack={() =>
                setView(
                  lyricsAlbum
                    ? { name: 'album', id: lyricsAlbum.id }
                    : { name: 'home' }
                )
              }
            />
          ) : (
            <div className="empty">
              <h3>Canción no encontrada</h3>
              <button className="btn btn-ghost" onClick={() => setView({ name: 'home' })}>
                Volver a la biblioteca
              </button>
            </div>
          ))}

        {view.name === 'songs' && (
          <section>
            <button className="back-btn" onClick={() => setView({ name: 'home' })}>
              ← Biblioteca
            </button>
            <div className="page-head">
              <h1>Canciones</h1>
              <p>
                {songsView.length} {songsView.length === 1 ? 'canción' : 'canciones'} ·{' '}
                {fmtTotal(songsView.reduce((sum, t) => sum + (t.duration || 0), 0))}
              </p>
              <div className="album-actions">
                <button
                  className="btn btn-primary"
                  disabled={!songsView.length}
                  onClick={() => playTrack(songsView[0], songsView.map((t) => t.id))}
                >
                  ▶ Reproducir todo
                </button>
                <button
                  className={`btn btn-ghost ${shuffle ? 'active' : ''}`}
                  disabled={!songsView.length}
                  onClick={() => playShuffled(songsView)}
                  title="Reproducir toda la biblioteca en orden aleatorio"
                >
                  <ShuffleIcon />
                  Aleatorio
                </button>
              </div>
            </div>
            {songsView.length ? (
              <TrackList
                tracks={songsView}
                albumsById={albumsById}
                currentId={currentId}
                isPlaying={isPlaying}
                showAlbum
                onPlay={(t) => playTrack(t, songsView.map((x) => x.id))}
                onLyrics={(t) => setView({ name: 'lyrics', id: t.id })}
                onDelete={deleteTrackFlow}
                canDelete={canEditItem}
              />
            ) : (
              <div className="empty">
                <h3>Tu biblioteca está vacía</h3>
                <p>Agrega tus canciones para empezar.</p>
              </div>
            )}
          </section>
        )}
      </main>

      <Player
        track={currentTrack}
        album={currentAlbum}
        isPlaying={isPlaying}
        driveEmbed={
          Boolean(currentTrack?.driveId) &&
          (!DRIVE_STREAM_BASE || driveEmbedId === currentTrack.id)
        }
        time={time}
        duration={duration}
        volume={volume}
        shuffle={shuffle}
        repeat={repeat}
        open={playerOpen}
        upNext={upNext}
        queueTracks={queueTracks}
        allTracks={sortedTracks}
        albumsById={albumsById}
        onToggle={toggle}
        onNext={() => next(false)}
        onPrev={prev}
        onSeek={seek}
        onVolume={setVolume}
        onShuffle={() => setShuffle((v) => !v)}
        onRepeat={() => setRepeat((r) => REPEAT_CYCLE[r])}
        onExpand={expandPlayer}
        onCollapse={collapsePlayer}
        onPickTrack={playFromLibrary}
        onPickQueue={playFromQueue}
        onPlayNext={playNextInQueue}
        onOpenAlbum={openAlbumFromPlayer}
        onLyrics={() =>
          currentTrack && setView({ name: 'lyrics', id: currentTrack.id })
        }
      />

      {toast && <div className="toast">{toast}</div>}
      {busy && <div className="busy">{busy}</div>}
      {albumModal && (
        <AlbumModal
          album={albumModal === 'new' || albumModal === 'new-spotify' ? null : albumModal}
          focusLink={albumModal === 'new-spotify'}
          onClose={() => setAlbumModal(null)}
          onSubmit={(data) =>
            albumModal === 'new' || albumModal === 'new-spotify'
              ? createAlbum(data)
              : saveAlbumEdits(albumModal, data)
          }
        />
      )}
    </div>
  );
}

function LyricsView({ track, album, canEdit, onSave, onBack }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  const startEdit = () => {
    setDraft(track.lyrics || '');
    setEditing(true);
  };

  return (
    <section>
      <button className="back-btn" onClick={onBack}>
        ← Volver
      </button>
      <div className="lyrics-head">
        <AlbumCover album={album || { name: track.title }} className="lyrics-cover" />
        <div className="lyrics-head-text">
          <div className="album-kicker">Letra</div>
          <h1>{track.title}</h1>
          <p className="lyrics-sub">
            {track.artist || album?.artist || 'Artista desconocido'}
            {album ? ` · ${album.name}` : ''}
          </p>
        </div>
      </div>

      {editing ? (
        <div className="lyrics-body">
          <textarea
            className="lyrics-edit"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder="Pega aquí la letra…"
            autoFocus
          />
          <div className="lyrics-actions">
            <button
              className="btn btn-primary"
              onClick={() => {
                onSave(draft);
                setEditing(false);
              }}
            >
              Guardar letra
            </button>
            <button className="btn btn-ghost" onClick={() => setEditing(false)}>
              Cancelar
            </button>
          </div>
        </div>
      ) : (
        <div className="lyrics-body">
          {track.lyrics ? (
            <p className="lyrics-text">{track.lyrics}</p>
          ) : (
            <p className="lyrics-empty">Esta canción no tiene letra todavía.</p>
          )}
          {canEdit && (
            <div className="lyrics-actions">
              <button
                className={`btn ${track.lyrics ? 'btn-ghost' : 'btn-primary'}`}
                onClick={startEdit}
              >
                {track.lyrics ? 'Editar letra' : 'Agregar letra'}
              </button>
            </div>
          )}
        </div>
      )}

      {(album?.spotifyUrl || album?.ytUrl) && (
        <div className="lyrics-links">
          {album?.spotifyUrl && (
            <a
              className="btn btn-ghost"
              href={album.spotifyUrl}
              target="_blank"
              rel="noreferrer"
            >
              Abrir en Spotify ↗
            </a>
          )}
          {album?.ytUrl && (
            <a className="btn btn-ghost" href={album.ytUrl} target="_blank" rel="noreferrer">
              Playlist en YouTube ↗
            </a>
          )}
        </div>
      )}
    </section>
  );
}

function AlbumModal({ album, onClose, onSubmit, focusLink = false }) {
  const editing = Boolean(album);
  const [name, setName] = useState(album?.name || '');
  const [artist, setArtist] = useState(album?.artist || '');
  const [spotifyUrl, setSpotifyUrl] = useState(album?.spotifyUrl || '');
  const [ytUrl, setYtUrl] = useState(album?.ytUrl || '');
  const [coverFile, setCoverFile] = useState(null);
  const [coverUrl, setCoverUrl] = useState(album?.coverUrl || '');
  const [linkState, setLinkState] = useState('');
  const fetchedRef = useRef(editing ? parseSpotifyAlbum(album?.spotifyUrl) : '');

  // Con un enlace de álbum de Spotify se completan nombre y portada solos.
  useEffect(() => {
    const id = parseSpotifyAlbum(spotifyUrl);
    if (!id || fetchedRef.current === id) return;
    fetchedRef.current = id;
    let alive = true;
    setLinkState('loading');
    const timer = setTimeout(() => {
      fetchSpotifyMeta(spotifyUrl)
        .then((meta) => {
          if (!alive || !meta) return;
          setSpotifyUrl(meta.url);
          setName((prev) => prev.trim() || meta.name);
          if (meta.coverUrl) setCoverUrl(meta.coverUrl);
          setLinkState('ok');
        })
        .catch(() => {
          if (!alive) return;
          fetchedRef.current = '';
          setLinkState('error');
        });
    }, 400);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [spotifyUrl]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form
        className="modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (!name.trim()) return;
          onSubmit({
            name: name.trim(),
            artist: artist.trim(),
            spotifyUrl: spotifyUrl.trim(),
            ytUrl: ytUrl.trim(),
            coverUrl: coverUrl || undefined,
            coverBlob: coverFile || undefined,
          });
        }}
      >
        <h2>{editing ? 'Editar álbum' : 'Nuevo álbum'}</h2>
        <label>
          Link de Spotify
          <input
            autoFocus={focusLink}
            value={spotifyUrl}
            onChange={(e) => setSpotifyUrl(e.target.value)}
            placeholder="https://open.spotify.com/album/…"
            inputMode="url"
            autoComplete="off"
          />
        </label>
        {linkState === 'loading' && <p className="link-note">Leyendo el enlace de Spotify…</p>}
        {linkState === 'ok' && (
          <p className="link-note ok">
            Nombre y portada cargados desde Spotify. El audio se agrega con tus archivos.
          </p>
        )}
        {linkState === 'error' && (
          <p className="link-note error">
            No se pudo leer ese enlace. Revisa que sea de un álbum y escribe el nombre a mano.
          </p>
        )}
        {!coverFile && coverUrl && (
          <div className="link-preview">
            <AlbumCover album={{ name: name || 'Álbum', coverUrl }} className="cover-xs" />
            <span>Portada tomada del enlace</span>
          </div>
        )}
        <label>
          Nombre
          <input
            autoFocus={!focusLink}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ej. Real Hasta la Muerte"
            required
          />
        </label>
        <label>
          Artista
          <input
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            placeholder="Opcional"
          />
        </label>
        <label>
          Portada
          <input
            type="file"
            accept="image/*"
            onChange={(e) => setCoverFile(e.target.files?.[0] || null)}
          />
        </label>
        <label>
          Link de YouTube
          <input
            value={ytUrl}
            onChange={(e) => setYtUrl(e.target.value)}
            placeholder="Opcional"
            inputMode="url"
          />
        </label>
        <div className="modal-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary">
            {editing ? 'Guardar' : 'Crear'}
          </button>
        </div>
      </form>
    </div>
  );
}
