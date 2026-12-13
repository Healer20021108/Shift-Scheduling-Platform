import { useState } from 'react';

const CUSTOM = '\u0000custom';

/**
 * 職級選單：列出門市設定的職級，另外可以「自行輸入」。
 * 原本用文字框加建議清單（datalist），框裡已經有職級時瀏覽器只會列出相同的那一個，
 * 等於選不到其他職級，所以改成真正的下拉選單。
 */
export function PositionSelect({
  value,
  positions,
  onChange,
  className,
  ariaLabel,
  id,
  allowEmpty = false,
}: {
  value: string;
  positions: string[];
  onChange: (value: string) => void;
  className?: string;
  ariaLabel?: string;
  id?: string;
  /** 允許「未設定」（批次套用時代表清空） */
  allowEmpty?: boolean;
}) {
  const known = positions.includes(value);
  // 'auto'：還沒有職級清單，直接顯示輸入框；'user'：使用者選了「自行輸入」，才自動把游標移進去
  const [typing, setTyping] = useState<false | 'auto' | 'user'>(() =>
    !!value && !known && positions.length === 0 ? 'auto' : false,
  );

  if (typing) {
    return (
      <span className={`position-custom${className ? ` ${className}` : ''}`}>
        <input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          maxLength={30}
          placeholder="輸入職級"
          aria-label={ariaLabel}
          autoFocus={typing === 'user'}
        />
        {positions.length > 0 && (
          <button type="button" className="link-btn" onClick={() => setTyping(false)} aria-label="改用職級選單">
            選單
          </button>
        )}
      </span>
    );
  }

  return (
    <select
      id={id}
      className={className}
      value={value}
      aria-label={ariaLabel}
      onChange={(e) => (e.target.value === CUSTOM ? setTyping('user') : onChange(e.target.value))}
    >
      {(allowEmpty || !value) && <option value="">未設定</option>}
      {positions.map((p) => (
        <option key={p} value={p}>
          {p}
        </option>
      ))}
      {value && !known && <option value={value}>{value}（不在職級清單）</option>}
      <option value={CUSTOM}>自行輸入…</option>
    </select>
  );
}
