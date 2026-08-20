import raw from '../shell/nowplaying-inner.html?raw'

// Right-hand "Now Playing" panel: artwork, track meta, up-next/history queue.
export default function NowPlaying() {
  return <div id="nowplaying" dangerouslySetInnerHTML={{ __html: raw }} />
}
