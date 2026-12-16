import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { PREVIEW_FONT, previewGrid } from '../excelPreview';
import type { Sheet } from '../xlsx';

/** A4 橫式扣掉邊界後大約可以印的寬度（px） */
const PRINT_WIDTH = 1040;

/** 在網頁上顯示匯出的 Excel 長什麼樣子；寬度自動縮放到畫面大小 */
export function ExcelPreview({ sheet }: { sheet: Sheet }) {
  const grid = useMemo(() => previewGrid(sheet), [sheet]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(0.6);

  useLayoutEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const fit = () => setZoom(Math.min(1, Math.max(0.35, (el.clientWidth - 4) / grid.width)));
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [grid.width]);

  const tableStyle = {
    width: grid.width,
    zoom,
    fontFamily: PREVIEW_FONT,
    '--print-zoom': String(Math.min(1, PRINT_WIDTH / grid.width)),
  } as CSSProperties;

  return (
    <div className="excel-preview" ref={wrapRef} role="region" aria-label="Excel 版面預覽" tabIndex={0}>
      <table className="excel-sheet" style={tableStyle}>
        <colgroup>
          {grid.cols.map((c) => (
            <col key={c.col} style={{ width: c.width }} />
          ))}
        </colgroup>
        <tbody>
          {grid.rows.map((r) => (
            <tr key={r.row} style={{ height: r.height }}>
              {r.cells.map((c) => (
                <td key={c.key} rowSpan={c.rowSpan > 1 ? c.rowSpan : undefined} colSpan={c.colSpan > 1 ? c.colSpan : undefined} style={c.style as CSSProperties}>
                  {c.text}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
