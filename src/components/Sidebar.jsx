import raw from '../shell/sidebar-inner.html?raw'

// Left navigation sidebar (Library, Playlists, Focus groups).
export default function Sidebar() {
  return <div id="sidebar" dangerouslySetInnerHTML={{ __html: raw }} />
}
