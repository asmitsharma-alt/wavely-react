import bgRaw from '../shell/bggradient-inner.html?raw'

// Animated gradient backdrop + full-screen visualizer canvas. These render
// before #app so their stacking order matches the original document.
export default function Background() {
  return (
    <>
      <div id="bgGradient" dangerouslySetInnerHTML={{ __html: bgRaw }} />
      <canvas id="vizCanvas" />
    </>
  )
}
