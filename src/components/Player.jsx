import { useEffect, useRef, useState } from 'react';
import AlbumCover from './AlbumCover';
import { fmtTime } from '../lib/utils';

const REPEAT_LABEL = { all: 'Repetir todo', one: 'Repetir una', off: 'Sin repetición' };

const Icon = {
  prev: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M19 20 9 12l10-8v16Z" fill="currentColor" />
      <rect x="5" y="4" width="2.6" height="16" rx="1.1" fill="currentColor" />
    </svg>
  ),
  next: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 4l10 8-10 8V4Z" fill="currentColor" />
      <rect x="16.4" y="4" width="2.6" height="16" rx="1.1" fill="currentColor" />
    </svg>
  ),
  play: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8 5.14v13.72c0 .8.87 1.3 1.56.9l10.8-6.86a1.05 1.05 0 0 0 0-1.8L9.56 4.24A1.05 1.05 0 0 0 8 5.14Z" fill="currentColor" />
    </svg>
  ),
  pause: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <rect x="7" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" />
      <rect x="13.4" y="5" width="3.6" height="14" rx="1.2" fill="currentColor" />
    </svg>
  ),
  shuffle: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3 6h3.2c1.4 0 2.7.7 3.5 1.8l6.6 8.4c.8 1.1 2.1 1.8 3.5 1.8H21" />
      <path d="M21 6h-1.2c-1.4 0-2.7.7-3.5 1.8l-1.1 1.4M3 18h3.2c1.4 0 2.7-.7 3.5-1.8l1.1-1.4" />
      <path d="M18 3l3 3-3 3M18 15l3 3-3 3" />
    </svg>
  ),
  repeat: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <path d="M7 22l-4-4 4-4" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
    </svg>
  ),
  repeatOne: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 2l4 4-4 4" />
      <path d="M3 11V9a4 4 0 0 1 4-4h14" />
      <path d="M7 22l-4-4 4-4" />
      <path d="M21 13v2a4 4 0 0 1-4 4H3" />
      <path d="M11.2 10.6 12.6 10v4.4" strokeWidth="1.7" />
    </svg>
  ),
  volume: (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" fill="currentColor" />
      <path d="M15 8.5a5 5 0 0 1 0 7M17.6 6a8.5 8.5 0 0 1 0 12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
    </svg>
  ),
  up: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 14 6-6 6 6" />
    </svg>
  ),
  down: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 10 6 6 6-6" />
    </svg>
  ),
  album: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8">
      <circle cx="12" cy="12" r="8.4" />
      <circle cx="12" cy="12" r="2.4" />
    </svg>
  ),
  list: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round">
      <path d="M4 7h16M4 12h16M4 17h10" />
    </svg>
  ),
  after: (
    <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 6h11M4 11h11M4 16h7" />
      <path d="M18 4v11m0 0 3.2-3.2M18 15l-3.2-3.2" />
    </svg>
  ),
};

function Eq() {
  return (
    <span className="eq" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

function SheetRow({ track, album, index, active, isPlaying, playMode, onPlay, onPlayNext }) {
  return (
    <li className={`sheet-row ${active ? 'is-active' : ''}`}>
      <button
        className="sheet-row-main"
        onClick={() => (playMode === 'next' ? onPlayNext(track.id) : onPlay(track.id))}
        aria-label={`${playMode === 'next' ? 'Poner después' : 'Reproducir'} ${track.title}`}
      >
        <span className="sheet-row-index">
          {active && isPlaying ? <Eq /> : String(index + 1).padStart(2, '0')}
        </span>
        <span className="sheet-row-info">
          <span className="sheet-row-title">{track.title}</span>
          <span className="sheet-row-sub">
            {[track.artist || album?.artist, album?.name].filter(Boolean).join(' · ') || 'ONDA'}
          </span>
        </span>
        <span className="sheet-row-dur">
          {track.driveId && !track.duration ? 'Drive' : fmtTime(track.duration)}
        </span>
      </button>
      {!active && (
        <button
          className="sheet-row-after"
          onClick={() => onPlayNext(track.id)}
          title="Reproducir después"
          aria-label={`Reproducir ${track.title} después de esta`}
        >
          {Icon.after}
        </button>
      )}
    </li>
  );
}

export default function Player({
  track,
  album,
  isPlaying,
  driveEmbed = false,
  time,
  duration,
  volume,
  shuffle,
  repeat,
  open,
  upNext,
  queueTracks = [],
  allTracks = [],
  albumsById = {},
  onToggle,
  onNext,
  onPrev,
  onSeek,
  onVolume,
  onShuffle,
  onRepeat,
  onLyrics,
  onExpand,
  onCollapse,
  onPickTrack,
  onPickQueue,
  onPlayNext,
  onOpenAlbum,
}) {
  const [tab, setTab] = useState('queue');
  const [playMode, setPlayMode] = useState('play');
  // El iframe de Drive se monta al abrir la hoja y se mantiene montado al
  // cerrarla, para que el audio siga sonando en segundo plano.
  const [driveArmed, setDriveArmed] = useState(false);
  const scrollRef = useRef(null);
  const pickerRef = useRef(null);

  useEffect(() => {
    if (!driveEmbed) setDriveArmed(false);
    else if (open) setDriveArmed(true);
  }, [driveEmbed, open]);

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e) => {
      if (e.key === 'Escape') onCollapse();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onCollapse]);

  useEffect(() => {
    if (open) {
      setPlayMode('play');
      scrollRef.current?.scrollTo({ top: 0 });
    }
  }, [open]);

  const pct = duration ? Math.min(100, (time / duration) * 100) : 0;
  const remaining = Math.max(0, (duration || 0) - (time || 0));
  const list = tab === 'queue' ? queueTracks : allTracks;
  const sheetVisible = open && Boolean(track);
  // Con el reproductor incrustado de Google, la hoja se mantiene montada
  // (aunque esté oculta) para que el audio no se corte.
  const sheetMounted = Boolean(track) && (open || driveEmbed);
  const driveViewUrl = track?.driveId
    ? `https://drive.google.com/file/d/${encodeURIComponent(track.driveId)}/view`
    : '';
  const drivePreviewUrl = track?.driveId
    ? `https://drive.google.com/file/d/${encodeURIComponent(track.driveId)}/preview`
    : '';
  const artistName = track ? track.artist || album?.artist || 'Artista desconocido' : '';
  const albumName = album?.name || '';

  const showPicker = (nextTab, nextMode) => {
    setTab(nextTab);
    setPlayMode(nextMode);
    requestAnimationFrame(() => {
      pickerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const handlePlayNext = (trackId) => {
    onPlayNext(trackId);
    setPlayMode('play');
  };

  const actions = [
    {
      key: 'album',
      label: 'Ver álbum',
      icon: Icon.album,
      onClick: () => album && onOpenAlbum(album.id),
      disabled: !album,
    },
    {
      key: 'pick',
      label: 'Escoger canción',
      icon: Icon.list,
      onClick: () => showPicker('library', 'play'),
    },
    {
      key: 'shuffle',
      label: 'Aleatorio',
      icon: Icon.shuffle,
      onClick: onShuffle,
      active: shuffle,
    },
    {
      key: 'next',
      label: 'Sonará después',
      icon: Icon.after,
      onClick: () => showPicker('library', 'next'),
      active: playMode === 'next',
    },
  ];

  return (
    <>
      <div className={`player ${track ? '' : 'is-empty'} ${sheetVisible ? 'is-open' : ''}`}>
        {!driveEmbed && (
          <div className="seek-wrap">
            <input
              className="seek"
              type="range"
              min="0"
              max={Math.max(duration || 0, 0.1)}
              step="0.5"
              value={Math.min(time, duration || 0)}
              onChange={(e) => onSeek(Number(e.target.value))}
              style={{ '--pct': `${pct}%` }}
              disabled={!track}
              aria-label="Posición de la canción"
            />
          </div>
        )}
        <div className="player-inner">
          <div className="now">
            <button
              type="button"
              className="now-cover-btn"
              onClick={onExpand}
              disabled={!track}
              aria-label="Agrandar reproductor"
              title="Agrandar reproductor"
            >
              <AlbumCover album={album} className="now-cover" />
            </button>
            <button
              type="button"
              className="now-text"
              onClick={onLyrics}
              disabled={!track}
              title={track ? 'Ver letra' : undefined}
              aria-label={track ? `Ver letra de ${track.title}` : undefined}
            >
              <span className="now-title">{track ? track.title : 'Nada sonando'}</span>
              <span className="now-sub">
                {track
                  ? [artistName, albumName].filter(Boolean).join(' · ')
                  : 'Elige una canción'}
              </span>
              {track && !driveEmbed && (
                <span className="now-time">
                  {fmtTime(time)} / {fmtTime(duration)}
                </span>
              )}
            </button>
            <button
              type="button"
              className="now-expand"
              onClick={onExpand}
              disabled={!track}
              aria-label="Agrandar reproductor"
              title="Agrandar reproductor"
            >
              {Icon.up}
            </button>
          </div>

          <div className="controls">
            <button
              className={`icon-btn ghost shuffle-btn ${shuffle ? 'on' : ''}`}
              onClick={onShuffle}
              aria-label="Aleatorio"
              title="Aleatorio"
            >
              {Icon.shuffle}
            </button>
            <button className="icon-btn" onClick={onPrev} disabled={!track} aria-label="Anterior" title="Anterior">
              {Icon.prev}
            </button>
            <button
              className="play-btn"
              onClick={onToggle}
              disabled={!track}
              aria-label={
                driveEmbed ? 'Abrir reproductor de Google Drive' : isPlaying ? 'Pausar' : 'Reproducir'
              }
            >
              {isPlaying && !driveEmbed ? Icon.pause : Icon.play}
            </button>
            <button className="icon-btn" onClick={onNext} disabled={!track} aria-label="Siguiente" title="Siguiente">
              {Icon.next}
            </button>
            <button
              className={`icon-btn ghost repeat-btn ${repeat !== 'off' ? 'on' : ''}`}
              onClick={onRepeat}
              aria-label={REPEAT_LABEL[repeat]}
              title={REPEAT_LABEL[repeat]}
            >
              {repeat === 'one' ? Icon.repeatOne : Icon.repeat}
            </button>
          </div>

          {!driveEmbed && (
            <div className="vol">
              <span className="vol-icon">{Icon.volume}</span>
              <input
                type="range"
                min="0"
                max="1"
                step="0.01"
                value={volume}
                onChange={(e) => onVolume(Number(e.target.value))}
                aria-label="Volumen"
              />
            </div>
          )}
        </div>
      </div>

      {sheetMounted && (
        <div
          className={`sheet-backdrop ${open ? '' : 'is-hidden'}`}
          onClick={onCollapse}
          aria-hidden={open ? undefined : true}
        >
          <section
            className="sheet"
            role="dialog"
            aria-modal="true"
            aria-label="Reproductor ampliado"
            onClick={(e) => e.stopPropagation()}
          >
            <button className="sheet-grip" onClick={onCollapse} aria-label="Cerrar reproductor">
              <span />
            </button>

            <div className="sheet-head">
              <div className="sheet-head-text">
                <span className="sheet-kicker">Reproduciendo</span>
                <span className="sheet-source">{albumName || 'Tu biblioteca'}</span>
              </div>
              <button className="icon-btn" onClick={onCollapse} aria-label="Cerrar" title="Cerrar">
                {Icon.down}
              </button>
            </div>

            <div className="sheet-scroll" ref={scrollRef}>
              {driveEmbed ? (
                <div className="drive-frame">
                  {driveArmed && (
                    <iframe
                      src={drivePreviewUrl}
                      title={`Google Drive: ${track.title}`}
                      allow="autoplay; encrypted-media; fullscreen"
                      allowFullScreen
                    />
                  )}
                </div>
              ) : (
                <div className="sheet-cover-wrap">
                  <AlbumCover album={album} className="sheet-cover" />
                </div>
              )}

              <div className="sheet-meta">
                <h2 className="sheet-title">{track.title}</h2>
                <p className="sheet-artist">{artistName}</p>
                <button
                  className="sheet-album-btn"
                  onClick={() => album && onOpenAlbum(album.id)}
                  disabled={!album}
                >
                  {Icon.album}
                  {albumName || 'Sin álbum'}
                </button>
              </div>

              {driveEmbed ? (
                <div className="sheet-drive-controls">
                  <button className="sheet-ctrl" onClick={onPrev} aria-label="Anterior" title="Anterior">
                    {Icon.prev}
                  </button>
                  <a
                    className="sheet-drive-open"
                    href={driveViewUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Abrir en Drive ↗
                  </a>
                  <button className="sheet-ctrl" onClick={onNext} aria-label="Siguiente" title="Siguiente">
                    {Icon.next}
                  </button>
                </div>
              ) : (
                <>
                  <div className="sheet-seek">
                    <input
                      className="seek"
                      type="range"
                      min="0"
                      max={Math.max(duration || 0, 0.1)}
                      step="0.5"
                      value={Math.min(time, duration || 0)}
                      onChange={(e) => onSeek(Number(e.target.value))}
                      style={{ '--pct': `${pct}%` }}
                      aria-label="Posición de la canción"
                    />
                    <div className="sheet-times">
                      <span>{fmtTime(time)}</span>
                      <span>-{fmtTime(remaining)}</span>
                    </div>
                  </div>

                  <div className="sheet-controls">
                    <button
                      className={`sheet-ctrl ghost ${shuffle ? 'on' : ''}`}
                      onClick={onShuffle}
                      aria-label="Aleatorio"
                      aria-pressed={shuffle}
                      title="Aleatorio"
                    >
                      {Icon.shuffle}
                    </button>
                    <button className="sheet-ctrl" onClick={onPrev} aria-label="Anterior" title="Anterior">
                      {Icon.prev}
                    </button>
                    <button
                      className="sheet-play"
                      onClick={onToggle}
                      aria-label={isPlaying ? 'Pausar' : 'Reproducir'}
                    >
                      {isPlaying ? Icon.pause : Icon.play}
                    </button>
                    <button className="sheet-ctrl" onClick={onNext} aria-label="Siguiente" title="Siguiente">
                      {Icon.next}
                    </button>
                    <button
                      className={`sheet-ctrl ghost ${repeat !== 'off' ? 'on' : ''}`}
                      onClick={onRepeat}
                      aria-label={REPEAT_LABEL[repeat]}
                      title={REPEAT_LABEL[repeat]}
                    >
                      {repeat === 'one' ? Icon.repeatOne : Icon.repeat}
                    </button>
                  </div>
                </>
              )}

              <div className="sheet-next">
                {driveEmbed ? (
                  'Play, pausa y avance están dentro del reproductor de Google Drive.'
                ) : upNext ? (
                  <>
                    A continuación: <b>{upNext.title}</b>
                  </>
                ) : shuffle ? (
                  'Aleatorio activado'
                ) : (
                  'Fin de la cola'
                )}
              </div>

              <div className="sheet-actions">
                {actions.map((action) => (
                  <button
                    key={action.key}
                    className={`sheet-action ${action.active ? 'on' : ''}`}
                    onClick={action.onClick}
                    disabled={action.disabled}
                    aria-pressed={action.active || undefined}
                  >
                    <span className="sheet-action-icon">{action.icon}</span>
                    <span>{action.label}</span>
                  </button>
                ))}
              </div>

              <div className="sheet-picker" ref={pickerRef}>
                <div className="sheet-picker-head">
                  <h3>{playMode === 'next' ? '¿Qué canción sigue?' : 'Canciones'}</h3>
                  <span>{queueTracks.length} en cola</span>
                </div>

                <div className="sheet-tabs" role="tablist">
                  <button
                    role="tab"
                    aria-selected={tab === 'queue'}
                    className={tab === 'queue' ? 'on' : ''}
                    onClick={() => setTab('queue')}
                  >
                    En cola
                  </button>
                  <button
                    role="tab"
                    aria-selected={tab === 'library'}
                    className={tab === 'library' ? 'on' : ''}
                    onClick={() => setTab('library')}
                  >
                    Biblioteca
                  </button>
                </div>

                {playMode === 'next' && (
                  <div className="sheet-hint">
                    <span>Toca una canción para que suene justo después de la actual.</span>
                    <button onClick={() => setPlayMode('play')}>Cancelar</button>
                  </div>
                )}

                {list.length ? (
                  <ul className="sheet-list">
                    {list.map((item, index) => (
                      <SheetRow
                        key={item.id}
                        track={item}
                        album={albumsById[item.albumId]}
                        index={index}
                        active={item.id === track.id}
                        isPlaying={isPlaying}
                        playMode={playMode}
                        onPlay={tab === 'queue' ? onPickQueue : onPickTrack}
                        onPlayNext={handlePlayNext}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="sheet-empty">
                    {tab === 'queue'
                      ? 'La cola está vacía. Elige una canción de la biblioteca.'
                      : 'Tu biblioteca está vacía.'}
                  </p>
                )}
              </div>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
