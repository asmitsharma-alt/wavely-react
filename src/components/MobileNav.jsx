import raw from '../shell/mobilenav-inner.html?raw'

// Bottom navigation bar shown on mobile widths.
export default function MobileNav() {
  return <div id="mobileNav" dangerouslySetInnerHTML={{ __html: raw }} />
}
