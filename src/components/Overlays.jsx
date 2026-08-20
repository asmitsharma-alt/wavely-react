import lyricsRaw from '../shell/lyricsview-inner.html?raw'
import vizPickerRaw from '../shell/vizpicker-inner.html?raw'
import miniPlayerRaw from '../shell/miniplayer-inner.html?raw'
import modalRaw from '../shell/modalbg-inner.html?raw'

// Body-level overlays, popovers, and the hidden <audio> elements. These are
// siblings of #app in the original document (no grid dependency), so each keeps
// its real root element with the id the engine expects.
export default function Overlays() {
  return (
    <>
      <div id="miniLyric" />

      <div id="lyricsView" dangerouslySetInnerHTML={{ __html: lyricsRaw }} />

      <div className="viz-picker" id="vizPicker" dangerouslySetInnerHTML={{ __html: vizPickerRaw }} />

      <div id="miniPlayer" className="glass" dangerouslySetInnerHTML={{ __html: miniPlayerRaw }} />

      <div className="modal-bg" id="modalBg" dangerouslySetInnerHTML={{ __html: modalRaw }} />

      <div id="ctxMenu" className="glass" style={{ background: 'rgba(30,30,40,0.96)' }} />

      <div id="toasts" />
      <div id="importBar" className="glass" />
      <div id="dropOverlay">📥<div>Drop audio or FLAC files to import</div></div>

      <input
        type="file"
        id="fileInput"
        accept="audio/*,.mp3,.flac,.aac,.m4a,.mp4,.ogg,.oga,.wav,.opus"
        multiple
        style={{ display: 'none' }}
      />

      <audio id="audio" crossOrigin="anonymous" />
      <audio id="audioNext" crossOrigin="anonymous" style={{ display: 'none' }} />
    </>
  )
}
