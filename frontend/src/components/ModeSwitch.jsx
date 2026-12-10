/** Unified shell mode switcher: Watch (solo + timeline) <-> Compare (universal side-by-side). */
export default function ModeSwitch({ mode, onWatch, onCompare }) {
  return (
    <div className="mode-switch seg-group" role="tablist" aria-label="Viewer mode">
      <button
        role="tab"
        aria-selected={mode === 'watch'}
        className={`seg-btn${mode === 'watch' ? ' active' : ''}`}
        onClick={mode === 'watch' ? undefined : onWatch}
        data-testid="mode-watch-btn"
        title="Watch any run solo, with the history timeline"
      >
        ▶ Watch
      </button>
      <button
        role="tab"
        aria-selected={mode === 'compare'}
        className={`seg-btn${mode === 'compare' ? ' active' : ''}`}
        onClick={mode === 'compare' ? undefined : onCompare}
        data-testid={mode === 'compare' ? 'mode-compare-btn' : 'open-delta-btn'}
        title="Compare any two runs side-by-side (input frames or real-N64 VIs)"
      >
        ◫ Compare
      </button>
    </div>
  );
}
