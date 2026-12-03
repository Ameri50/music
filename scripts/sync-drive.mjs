#!/usr/bin/env node
// Genera public/drive-library.json a partir de la carpeta pública de Google
// Drive. No usa API key: lee el listado HTML de embeddedfolderview, que es
// público para carpetas compartidas con "cualquiera con el enlace".
//
// Uso: node scripts/sync-drive.mjs [ruta-de-salida]

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const ROOT_FOLDER = '1WWSuLWClQS2ykRA8It_dKcv9viQOgjXE';
const SOURCE_URL = `https://drive.google.com/drive/folders/${ROOT_FOLDER}?usp=sharing`;
const OUT_PATH = resolve(process.argv[2] || 'public/drive-library.json');

const AUDIO_RE = /\.(mp3|m4a|aac|wav|ogg|opus|flac|mpeg)$/i;
const IMAGE_RE = /\.(jpe?g|png|webp|gif)$/i;
const EXT_RE = /\.(mp3|mpeg|m4a|aac|wav|ogg|opus|flac)$/i;
const JUNK_RE = /^(\.ds_store|thumbs\.db)$/i;
const TELEGRAM_RE = /^telegram-cloud-document/i;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decodeEntities(value) {
  return value.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, entity) => {
    if (entity[0] === '#') {
      const code =
        entity[1].toLowerCase() === 'x'
          ? parseInt(entity.slice(2), 16)
          : parseInt(entity.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[entity.toLowerCase()] ?? whole;
  });
}

async function fetchList(folderId) {
  const url = `https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(
    folderId
  )}&list`;
  const res = await fetch(url, {
    headers: {
      'user-agent':
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36',
      'accept-language': 'es,en;q=0.8',
    },
  });
  if (!res.ok) throw new Error(`Drive respondió ${res.status} para ${folderId}`);
  const html = await res.text();
  const blocks = html.matchAll(
    /<div class="flip-entry" id="entry-([\w-]+)"[\s\S]*?(?=<div class="flip-entry" id="entry-|$)/g
  );
  const items = [];
  for (const match of blocks) {
    const id = match[1];
    const block = match[0];
    const title = block.match(/flip-entry-title[^>]*>([\s\S]*?)</);
    const name = decodeEntities(title ? title[1] : '')
      .replace(/<[^>]+>/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!name || JUNK_RE.test(name)) continue;
    items.push({ id, name, folder: block.includes(`drive/folders/${id}`) });
  }
  return items;
}

function cleanBase(name) {
  let base = String(name).replace(/^SpotiDownloader\.com\s*[-–]\s*/i, '');
  while (EXT_RE.test(base)) base = base.replace(EXT_RE, '');
  return base.replace(/_+/g, ' ').replace(/\s+/g, ' ').trim();
}

function splitArtist(name) {
  const base = cleanBase(name);
  const match = base.match(/^(.*?)\s+[-–—]\s+(.+)$/);
  if (match) return { artist: match[1].trim(), title: match[2].trim() || base };
  return { artist: '', title: base };
}

function normalizeTitle(title) {
  return String(title)
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/&/g, 'y')
    .replace(/[^a-z0-9]+/g, '');
}

function albumName(raw) {
  return cleanBase(raw) || raw;
}

function artistFromAlbumName(name) {
  const thisIs = name.match(/^This Is\s+(.+)$/i);
  if (thisIs) return thisIs[1].trim();
  if (name === name.toUpperCase() && name.length <= 12) return name;
  return '';
}

async function collectFiles(folderId) {
  const items = await fetchList(folderId);
  const result = { audio: [], images: [], folders: [] };
  for (const item of items) {
    if (item.folder) {
      result.folders.push(item);
    } else if (AUDIO_RE.test(item.name)) {
      result.audio.push(item);
    } else if (IMAGE_RE.test(item.name)) {
      result.images.push(item);
    }
  }
  return result;
}

async function makeCollection(folder, { parseArtist, recursive }) {
  const collected = await collectFiles(folder.id);
  const audio = [...collected.audio];
  let images = [...collected.images];
  if (recursive) {
    for (const sub of collected.folders) {
      const nested = await makeCollection(sub, { parseArtist, recursive: true });
      audio.push(...nested.audio);
      if (!images.length) images = nested.images;
    }
  }
  const tracks = audio.map((file) => {
    const { artist, title } = parseArtist
      ? splitArtist(file.name)
      : { artist: '', title: cleanBase(file.name) };
    return {
      id: file.id,
      file: file.name,
      title: title || cleanBase(file.name),
      artist,
    };
  });
  return {
    folderId: folder.id,
    name: albumName(folder.name),
    parseArtist,
    audio: tracks,
    images,
    coverId: images[0]?.id || '',
    mergedInto: null,
  };
}

async function main() {
  console.log(`Leyendo ${SOURCE_URL}`);
  const rootItems = await fetchList(ROOT_FOLDER);
  const rootFolders = rootItems.filter((item) => item.folder);
  const rootAudio = rootItems.filter(
    (item) => !item.folder && AUDIO_RE.test(item.name) && !TELEGRAM_RE.test(item.name)
  );
  const nuevas = rootFolders.find((item) => item.name.toLowerCase() === 'nuevas canciones');

  const collections = [];

  // 1) Carpetas de álbumes dentro de "nuevas canciones": mandan sobre las
  //    canciones sueltas para no duplicar el mismo tema.
  if (nuevas) {
    const nuevasItems = await collectFiles(nuevas.id);
    for (const folder of nuevasItems.folders) {
      collections.push(await makeCollection(folder, { parseArtist: false, recursive: true }));
    }
  }

  // 2) Otras carpetas en la raíz (álbumes nuevos que se agreguen).
  for (const folder of rootFolders) {
    if (nuevas && folder.id === nuevas.id) continue;
    collections.push(await makeCollection(folder, { parseArtist: false, recursive: true }));
  }

  // 3) Canciones sueltas dentro de "nuevas canciones".
  if (nuevas) {
    const loose = await makeCollection(nuevas, { parseArtist: true, recursive: false });
    if (loose.audio.length) collections.push({ ...loose, name: 'Nuevas canciones' });
  }

  // 4) Canciones sueltas en la raíz.
  if (rootAudio.length) {
    const tracks = rootAudio.map((file) => {
      const { artist, title } = splitArtist(file.name);
      return { id: file.id, file: file.name, title: title || cleanBase(file.name), artist };
    });
    collections.push({
      folderId: ROOT_FOLDER,
      name: 'Sueltas',
      parseArtist: true,
      audio: tracks,
      images: [],
      coverId: '',
      mergedInto: null,
    });
  }

  // "This Is ROA" se integra en el álbum "ROA" si existe.
  const byName = new Map(collections.map((collection) => [collection.name.toLowerCase(), collection]));
  for (const collection of collections) {
    const match = collection.name.match(/^This Is\s+(.+)$/i);
    const target = match && byName.get(match[1].trim().toLowerCase());
    if (target && target !== collection) collection.mergedInto = target;
  }

  const seen = new Set();
  const albums = [];
  const tracks = [];

  for (const collection of collections) {
    if (collection.mergedInto) continue;
    const own = [...collection.audio];
    for (const other of collections) {
      if (other.mergedInto === collection) own.push(...other.audio);
    }
    const artists = new Map();
    let kept = 0;
    const albumId = collection.folderId;
    for (const track of own) {
      const key = normalizeTitle(track.title);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const artist = collection.parseArtist
        ? track.artist || artistFromAlbumName(collection.name)
        : artistFromAlbumName(collection.name);
      if (artist) artists.set(artist, (artists.get(artist) || 0) + 1);
      tracks.push({
        id: track.id,
        albumId,
        title: track.title,
        artist,
        fileName: track.file,
      });
      kept += 1;
    }
    if (!kept) continue;
    const mainArtist = [...artists.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
    albums.push({
      id: albumId,
      name: collection.name,
      artist: mainArtist,
      coverId: collection.coverId,
      aliases: collections
        .filter((other) => other.mergedInto === collection)
        .map((other) => other.name),
    });
  }

  // Sin marca de tiempo: si la carpeta no cambió, el archivo queda idéntico y
  // el workflow no crea un commit cada 10 minutos.
  const manifest = {
    version: 1,
    source: SOURCE_URL,
    albums: albums.map((album, index) => ({ ...album, order: index })),
    tracks: tracks.map((track, index) => ({ ...track, order: index })),
  };

  await mkdir(dirname(OUT_PATH), { recursive: true });
  await writeFile(OUT_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

  console.log(`Listo: ${albums.length} álbumes, ${tracks.length} canciones → ${OUT_PATH}`);
  for (const album of manifest.albums) {
    const count = tracks.filter((track) => track.albumId === album.id).length;
    console.log(`  · ${album.name} (${album.artist || 'varios'}): ${count} canciones`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
