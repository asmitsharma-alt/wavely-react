// Idiomatic JSX version of the bottom transport bar (worked migration example).
// All ids/classes are preserved verbatim so the existing engine (public/engine.js)
// still binds handlers and drives playback state exactly as before. The next step
// would be to move this behavior into React state/hooks and drop the engine's
// dependency on these ids.
export default function PlayerBar() {
  return (
    <div id="player">
      <div className="pb-left">
        <img id="pbArt" src="" alt="Mini album artwork in player bar" />
        <div className="pb-meta">
          <div className="t" id="pbTitle">—</div>
          <div className="a" id="pbArtist"></div>
        </div>
      </div>

      <div className="pb-center">
        <div className="pb-controls">
          <button id="btnShuffle" title="Shuffle" aria-label="Shuffle" aria-pressed="false">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="16 3 21 3 21 8" />
              <line x1="4" y1="20" x2="21" y2="3" />
              <polyline points="21 16 21 21 16 21" />
              <line x1="15" y1="15" x2="21" y2="21" />
              <line x1="4" y1="4" x2="9" y2="9" />
            </svg>
          </button>
          <button id="btnPrev" title="Previous" aria-label="Previous track">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <path d="M6 6h2v12H6zm3.5 6l8.5 6V6z" />
            </svg>
          </button>
          <button className="play" id="btnPlay" title="Play" aria-label="Play" aria-pressed="false">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor">
              <path d="M8 5v14l11-7z" />
            </svg>
          </button>
          <button id="btnNext" title="Next" aria-label="Next track">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor">
              <path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z" />
            </svg>
          </button>
          <button id="btnRepeat" title="Repeat" aria-label="Repeat" aria-pressed="false">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="17 1 21 5 17 9" />
              <path d="M3 11V9a4 4 0 0 1 4-4h14" />
              <polyline points="7 23 3 19 7 15" />
              <path d="M21 13v2a4 4 0 0 1-4 4H3" />
            </svg>
          </button>
        </div>

        <div className="prog-wrap">
          <span id="curTime">0:00</span>
          <div
            className="progress"
            id="progress"
            role="slider"
            tabIndex={0}
            aria-label="Seek"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={0}
            style={{ position: 'relative', height: '18px', background: 'none', borderRadius: '4px', overflow: 'visible', width: '100%' }}
          >
            <canvas id="progressCanvas" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }} />
            <div className="prog-fill" id="progFill" style={{ height: '100%', background: 'transparent', width: '0%', position: 'relative' }} />
          </div>
          <span id="durTime">0:00</span>
        </div>
      </div>

      <div className="pb-right">
        <span className="heart" id="pbHeart" role="button" tabIndex={0} title="Like" aria-label="Like" aria-pressed="false">
          <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
          </svg>
        </span>
        <button className="icon-btn" id="btnLyrics" title="Lyrics" aria-label="Lyrics">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
          </svg>
        </button>
        <button className="icon-btn" id="btnQueue" title="Queue" aria-label="Queue">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="8" y1="6" x2="21" y2="6" />
            <line x1="8" y1="12" x2="21" y2="12" />
            <line x1="8" y1="18" x2="21" y2="18" />
            <line x1="3" y1="6" x2="3.01" y2="6" />
            <line x1="3" y1="12" x2="3.01" y2="12" />
            <line x1="3" y1="18" x2="3.01" y2="18" />
          </svg>
        </button>
        <button className="icon-btn" id="btnViz" title="Visualizer" aria-label="Visualizer">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3v18M3 12h18M5.6 5.6l12.8 12.8M18.4 5.6L5.6 18.4" />
          </svg>
        </button>
        <div className="vol-wrap">
          <button className="icon-btn" id="btnMute" title="Mute" aria-label="Mute" aria-pressed="false">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
              <path d="M19.07 4.93a10 10 0 0 1 0 14.14M15.54 8.46a5 5 0 0 1 0 7.07" />
            </svg>
          </button>
          <div className="vol" id="vol" role="slider" tabIndex={0} aria-label="Volume" aria-valuemin={0} aria-valuemax={100} aria-valuenow={100}>
            <div className="vol-fill" id="volFill" />
          </div>
        </div>
        <button className="icon-btn" id="btnMini" title="Pop-out Mini Player" aria-label="Pop-out mini player">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect x="4" y="5" width="16" height="12" rx="2" />
            <path d="M8 21h8" />
            <path d="M12 17v4" />
            <rect x="13" y="11" width="5" height="4" rx="1" />
          </svg>
        </button>
      </div>
    </div>
  )
}
