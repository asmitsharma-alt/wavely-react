import raw from '../shell/titlebar-inner.html?raw'

// Top title bar: brand, search, action buttons, window controls.
// Inner markup is injected verbatim so the engine can bind by id and the
// inline SVG icons render identically. Migration seam: replace `raw` with
// real JSX incrementally.
export default function TitleBar() {
  return <div id="titlebar" dangerouslySetInnerHTML={{ __html: raw }} />
}
