import { useEffect, useState, useSyncExternalStore } from 'react';
import type { FrameController, SkySnapshot } from './projection';
import { subscribeTraffic, trafficBytes, trafficEntries } from './traffic';

const controller: FrameController | undefined = (
  window as unknown as { __sky?: FrameController }
).__sky;

// 外围台账面板：React 只负责渲染历史与流量表，放映关键路径不经过 React。
export default function Panels() {
  const [snap, setSnap] = useState<SkySnapshot | null>(controller?.snapshot ?? null);

  useEffect(() => (controller ? controller.subscribe(setSnap) : () => {}), []);
  const traffic = useSyncExternalStore(subscribeTraffic, () => trafficBytes());

  if (!snap) return null;
  const frame = snap.frame;

  return (
    <>
      <h2>逐次选择台账</h2>
      <table id="history">
        <thead>
          <tr>
            <th>序</th><th>朝向</th><th>等待→出画 (ms)</th>
            <th>本次新到资料</th><th>字节</th><th>标签星号</th>
          </tr>
        </thead>
        <tbody>
          {snap.history.map((rec) => (
            <tr key={rec.seq} data-centre={rec.centre}>
              <td>{rec.seq}</td>
              <td>{rec.centre}°</td>
              <td>{Math.round(rec.presentedAt - rec.selectedAt)}</td>
              <td>{rec.fetched.map((f) => f.url.split('/sky/')[1]).join('、') || '会话缓存'}</td>
              <td>{rec.fetched.reduce((n, f) => n + f.bytes, 0)}</td>
              <td className="ids">
                {frame && rec.centre === frame.centre
                  ? frame.boxes.map((b) => `S${b.id}`).join(' ')
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2>资料流量明细（重复响应照计）</h2>
      <table id="traffic-log">
        <thead><tr><th>#</th><th>资料</th><th>实收字节</th></tr></thead>
        <tbody>
          {trafficEntries().map((e, i) => (
            <tr key={i}>
              <td>{i + 1}</td>
              <td>{e.url.split('/sky/')[1]}</td>
              <td>{e.bytes}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="traffic-sum">累计实收 {traffic} 字节（预算 8192）。</p>
    </>
  );
}
