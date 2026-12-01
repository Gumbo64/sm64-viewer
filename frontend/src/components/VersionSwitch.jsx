import { VERSIONS, VERSION_LABEL, VERSION_NAME } from '../lib/roms';

/**
 * The player's game-version control (top bar): US | JP. `running`: the
 * version the game reports (game.get_version()), `stored`: versions with a
 * ROM. A version without a ROM is dimmed; picking it asks for the ROM.
 */
export default function VersionSwitch({ running, stored, onPick }) {
  return (
    <span className="version-switch" role="group" aria-label="Game version">
      {VERSIONS.map((v) => {
        const has = stored.includes(v);
        const on = running === v;
        return (
          <button
            key={v}
            className={`toggle${has ? '' : ' missing'}`}
            aria-pressed={on}
            data-version={v}
            onClick={() => !on && onPick(v)}
            title={
              on
                ? `Playing on ${VERSION_NAME[v]}`
                : has
                  ? `Play this replay on ${VERSION_NAME[v]} (reloads at this frame)`
                  : `Add the ${VERSION_NAME[v]} ROM to play on it`
            }
          >
            {VERSION_LABEL[v]}
            {!has && '+'}
          </button>
        );
      })}
    </span>
  );
}
