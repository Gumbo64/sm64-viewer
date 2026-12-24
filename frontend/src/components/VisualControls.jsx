import { memo, useSyncExternalStore } from 'react';

const FILTERS = [
  [1, 'Floors', '#91a1ff'],
  [2, 'Walls', '#53e87a'],
  [4, 'Ceilings', '#ff8080'],
  [8, 'Edges', '#d6dceb'],
];
const FLY_HELP = 'Click to look around · Esc or click again to release · Drag on touchscreens · WASD or arrows to fly · Space / E up · Shift / Q down · Wheel changes speed';
const ORBIT_HELP = 'Left drag to pan · Middle drag to pan along the ground · Right drag to orbit · Wheel to zoom · On touchscreens, drag to orbit or use two fingers to pan and pinch';

function VisualSlider({ label, name, min, max, step, value, text, onValue }) {
  // Write through on every input, even when React's change tracker has
  // already seen the value. The setters ignore duplicate change events.
  const commit = event => onValue(event.currentTarget.valueAsNumber);
  return (
    <label className="visual-slider">
      {label}
      <input type="range" min={min} max={max} step={step} value={value}
        aria-label={name} aria-valuetext={text} onInput={commit} onChange={commit} />
      <span className="mono" aria-hidden="true">{text}</span>
    </label>
  );
}

// The replay top bar renders every frame. Only settings changes need to
// reconcile the sliders while the player and its controls stay the same.
export default memo(function VisualControls({ controls }) {
  const { collision, flags, opacity, hitboxes, infiniteDraw, trail, freecam, scheme, speed, sensitivity } =
    useSyncExternalStore(controls.subscribe, controls.getSettings);
  if (controls.available === false) {
    return <span className="small">Freecam and overlays unavailable in this engine build</span>;
  }
  const percent = Math.round(opacity * 100);
  return (
    <div className="visual-controls" role="group" aria-label="Scene view">
      <div className="visual-toggles">
        <button type="button" aria-pressed={collision} onClick={controls.toggleCollision}
          title="Replace level terrain with collision geometry">
          <svg viewBox="0 0 18 18" aria-hidden="true">
            <path d="m1 7 8-4 8 4-8 4zM1 11l8 4 8-4M9 3v8" />
          </svg>
          Collision
        </button>
        <button type="button" aria-pressed={hitboxes} onClick={controls.toggleHitboxes}
          title="Show object hitboxes in the current view">
          <svg viewBox="0 0 18 18" aria-hidden="true">
            <ellipse cx="9" cy="4.5" rx="6" ry="2.5" />
            <path d="M3 4.5v9a6 2.5 0 0 0 12 0v-9M3 13.5a6 2.5 0 0 1 12 0" />
          </svg>
          Hitboxes
        </button>
        <button type="button" aria-pressed={freecam} onClick={controls.toggleFreecam}
          title={scheme === 'fly' ? FLY_HELP : ORBIT_HELP}>
          <svg viewBox="0 0 18 18" aria-hidden="true">
            <rect x="1" y="4" width="10" height="10" rx="2" />
            <path d="m11 8 6-3v8l-6-3" />
          </svg>
          Freecam
        </button>
        <button type="button" className="visual-infinite-draw" aria-pressed={infiniteDraw}
          onClick={controls.toggleInfiniteDraw}
          title={infiniteDraw ? 'Restore normal draw distance and detail' : 'Show distant terrain and objects at full detail'}>
          <svg viewBox="0 0 18 18" aria-hidden="true">
            <path d="M9 9C7 6 6 5 4.5 5a4 4 0 0 0 0 8C8 13 10 5 13.5 5a4 4 0 0 1 0 8C12 13 11 12 9 9Z" />
          </svg>
          Inf Draw
        </button>
        <span className="visual-trail">
          <button type="button" aria-pressed={trail} onClick={controls.toggleTrail}
            title="Color Mario’s path by speed and preview visited frames ahead when rewinding">
            <svg viewBox="0 0 18 18" aria-hidden="true">
              <circle cx="3.5" cy="14" r="2" />
              <path d="M5.5 14h7a2.5 2.5 0 0 0 0-5h-7a2.5 2.5 0 0 1 0-5h7" />
              <circle cx="14.5" cy="4" r="2" />
            </svg>
            Trail
          </button>
          {trail && (
            <button type="button" className="visual-clear" onClick={controls.clearTrail}
              title="Clear the trail in this area only">Clear</button>
          )}
        </span>
      </div>
      {collision && (
        <>
          <div className="visual-filters" role="group" aria-label="Collision geometry">
            {FILTERS.map(([bit, label, color]) => (
              <button key={bit} type="button" aria-pressed={!!(flags & bit)} style={{ '--swatch': color }}
                onClick={() => controls.toggleFlag(bit)}>
                {label}
              </button>
            ))}
          </div>
          <VisualSlider label="Opacity" name="Collision opacity" min={0} max={100} step={1}
            value={percent} text={`${percent}%`} onValue={value => controls.setOpacity(value / 100)} />
        </>
      )}
      {freecam && (
        <div className="visual-snaps">
          <div className="visual-scheme" role="group" aria-label="Camera scheme">
            <button type="button" aria-pressed={scheme === 'fly'} title={FLY_HELP}
              onClick={() => controls.setScheme('fly')}>Fly</button>
            <button type="button" aria-pressed={scheme === 'orbit'} title={ORBIT_HELP}
              onClick={() => controls.setScheme('orbit')}>Orbit</button>
          </div>
          <VisualSlider label="Sens" name="Freecam sensitivity" min={0.2} max={3} step={0.1}
            value={sensitivity} text={`${sensitivity.toFixed(1)}×`} onValue={controls.setSensitivity} />
          <div className="visual-snap-buttons">
            <button type="button" onClick={controls.snapLakitu} title="Copy Lakitu’s current view">Snap to Lakitu</button>
            <button type="button" onClick={controls.snapMario} title="Frame Mario from this direction">Snap to Mario</button>
            {scheme === 'fly' && (
              <span className="mono small" title={FLY_HELP} aria-label="Fly speed">Speed {Number(speed.toPrecision(2))}×</span>
            )}
          </div>
        </div>
      )}
    </div>
  );
});
