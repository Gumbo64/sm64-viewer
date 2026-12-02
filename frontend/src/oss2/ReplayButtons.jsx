import { formatClock, replayM64Url } from './api';

/**
 * Reusable Replay action buttons for any OSS2 Facet / Stage / Lens / Side / Quest node.
 * Shows Entering, Leaving, Side 0->1 / 1->0 crossings, Fastest Inside, and Lens Payoff
 * replays, each seeking 150 frames (~5s) before the transition moment + .m64 download link.
 */
export default function FacetReplayButtons({ node, run, onPlayReplay }) {
  if (!run || !node) return null;
  const rep = node.stats?.replays || {};
  const isSide = node.kind === 'Side';
  const isLens = node.kind === 'Lens';

  const items = [];

  if (rep.enter_cell) {
    items.push({
      key: 'enter',
      tone: 'enter',
      label: isSide ? '▶ Enter Plane Zone' : '▶ Replay Entering',
      cell: rep.enter_cell,
      title: `${node.name} · Entering (f${rep.enter_cell.frames})`,
    });
  }

  if (rep.leave_cell) {
    items.push({
      key: 'leave',
      tone: 'leave',
      label: isSide ? '▶ Leave Plane Zone' : '▶ Replay Leaving',
      cell: rep.leave_cell,
      title: `${node.name} · Leaving (f${rep.leave_cell.frames})`,
    });
  }

  if (isSide) {
    if (rep.cross_0_to_1_cell) {
      items.push({
        key: 'c01',
        tone: 'cross01',
        label: '▶ Replay Side 0 → 1 (+n)',
        cell: rep.cross_0_to_1_cell,
        title: `${node.name} · Cross Side 0 → 1 (f${rep.cross_0_to_1_cell.frames})`,
      });
    }
    if (rep.cross_1_to_0_cell) {
      items.push({
        key: 'c10',
        tone: 'cross10',
        label: '▶ Replay Side 1 → 0 (-n)',
        cell: rep.cross_1_to_0_cell,
        title: `${node.name} · Cross Side 1 → 0 (f${rep.cross_1_to_0_cell.frames})`,
      });
    }
    if (rep.side0_cell && rep.side0_cell.id !== rep.enter_cell?.id && rep.side0_cell.id !== rep.cross_1_to_0_cell?.id) {
      items.push({
        key: 's0',
        tone: 'fast',
        label: '▶ Fastest Side 0 (-n)',
        cell: rep.side0_cell,
        title: `${node.name} · Side 0 (f${rep.side0_cell.frames})`,
      });
    }
    if (rep.side1_cell && rep.side1_cell.id !== rep.enter_cell?.id && rep.side1_cell.id !== rep.cross_0_to_1_cell?.id) {
      items.push({
        key: 's1',
        tone: 'fast',
        label: '▶ Fastest Side 1 (+n)',
        cell: rep.side1_cell,
        title: `${node.name} · Side 1 (f${rep.side1_cell.frames})`,
      });
    }
  }

  if (rep.best_cell && rep.best_cell.id !== rep.enter_cell?.id) {
    items.push({
      key: 'best',
      tone: 'fast',
      label: '▶ Replay Fastest Inside',
      cell: rep.best_cell,
      title: `${node.name} · Fastest Inside (f${rep.best_cell.frames})`,
    });
  }

  if (isLens && rep.payoff_cell) {
    items.push({
      key: 'payoff',
      tone: 'payoff',
      label: '▶ Replay Speed Payoff',
      cell: rep.payoff_cell,
      title: `${node.name} · Speed Payoff (f${rep.payoff_cell.frames})`,
    });
  }

  if (!items.length) {
    return (
      <div className="oss2-card">
        <div className="oss2-card-title">🎬 Replays</div>
        <span className="oss2-muted">No cells in this run have visited this facet yet.</span>
      </div>
    );
  }

  return (
    <div className="oss2-card">
      <div className="oss2-card-title">🎬 Replays (seeks 5s before event)</div>
      <div className="oss2-replay-list">
        {items.map((it) => (
          <div key={it.key} className="oss2-replay-row">
            <button
              className={`oss2-replay-btn ${it.tone}`}
              onClick={() => onPlayReplay?.(it.cell, it.title)}
              title={`Watch SM64 replay starting at f${Math.max(0, it.cell.frames - 150)} -> f${it.cell.frames} (cell #${it.cell.id})`}
            >
              <span>{it.label}</span>
              <span className="oss2-mono" style={{ opacity: 0.9, fontSize: 10.5 }}>
                f{it.cell.frames} ({formatClock(it.cell.frames)})
              </span>
            </button>
            <a
              className="oss2-replay-dl"
              href={replayM64Url(run, it.cell.id, { download: true })}
              download={`${run}-${node.name}-${it.key}-f${it.cell.frames}.m64`}
              title={`Download .m64 up to cell #${it.cell.id} (f${it.cell.frames})`}
              onClick={(e) => e.stopPropagation()}
            >
              ⬇ .m64
            </a>
          </div>
        ))}
      </div>
    </div>
  );
}
