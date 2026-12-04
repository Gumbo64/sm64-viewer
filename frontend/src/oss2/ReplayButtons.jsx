import { formatClock, isStaticMode, replayM64Url } from './api';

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
  const onBestRun = rep.on_best_run;
  const sourceTag = onBestRun === true ? 'Best Run' : onBestRun === false ? 'Archive fallback' : null;

  const items = [];

  if (rep.enter_cell) {
    items.push({
      key: 'enter',
      tone: 'enter',
      label: isSide ? '▶ Enter Plane Zone' : '▶ Replay Entering',
      cell: rep.enter_cell,
      title: `${node.name} · Entering (f${rep.enter_cell.frames})${sourceTag ? ` · ${sourceTag}` : ''}`,
    });
  }

  if (rep.leave_cell) {
    items.push({
      key: 'leave',
      tone: 'leave',
      label: isSide ? '▶ Leave Plane Zone' : '▶ Replay Leaving',
      cell: rep.leave_cell,
      title: `${node.name} · Leaving (f${rep.leave_cell.frames})${sourceTag ? ` · ${sourceTag}` : ''}`,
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

  // Static snapshot (GitHub Pages): only pre-built replays are playable.
  for (let i = items.length - 1; i >= 0; i--) {
    if (!replayM64Url(run, items[i].cell.id)) items.splice(i, 1);
  }

  if (!items.length) {
    if (isStaticMode()) return null;
    return (
      <div className="oss2-card">
        <div className="oss2-card-title">🎬 Replays</div>
        <span className="oss2-muted">No cells in this run have visited this facet yet.</span>
      </div>
    );
  }

  return (
    <div className="oss2-card">
      <div className="oss2-card-title" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
        <span>🎬 Replays (seeks 5s before event)</span>
        {onBestRun === true && (
          <span
            className="oss2-pill"
            style={{
              background: 'rgba(250, 204, 21, 0.18)',
              color: '#fde047',
              borderColor: 'rgba(250, 204, 21, 0.45)',
              fontSize: 10,
            }}
            title="Entering/leaving replays follow the current best-progress run lineage"
          >
            ★ Best Run
          </span>
        )}
        {onBestRun === false && (
          <span
            className="oss2-pill dim"
            style={{ fontSize: 10 }}
            title="Facet not visited on the current best run; showing earliest archive replay"
          >
            Archive fallback
          </span>
        )}
      </div>
      <div className="oss2-replay-list">
        {items.map((it) => {
          const itemBest = it.cell.on_best_run ?? onBestRun;
          const itemTag = itemBest === true ? ' [Best Run]' : itemBest === false ? ' [Archive fallback]' : '';
          return (
            <div key={it.key} className="oss2-replay-row">
              <button
                className={`oss2-replay-btn ${it.tone}`}
                onClick={() => onPlayReplay?.(it.cell, it.title)}
                title={`Watch SM64 replay starting at f${Math.max(0, it.cell.frames - 150)} -> f${it.cell.frames} (cell #${it.cell.id})${itemTag}`}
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
          );
        })}
      </div>
    </div>
  );
}
