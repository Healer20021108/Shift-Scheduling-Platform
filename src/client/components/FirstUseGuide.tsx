import { useLayoutEffect, useRef, useState } from 'react';
import { LOCAL_MODE, SYNC_AVAILABLE } from '@local';
import { Icon } from './ui';
import './FirstUseGuide.css';

const editing = [
  {
    view: 'settings', icon: 'settings', label: '設定', title: '先設定你的門市',
    text: SYNC_AVAILABLE || !LOCAL_MODE ? '在「設定」確認營業時間與每時段最少人數。' : '在「設定」按「新增門市」，輸入店名，再確認營業時間與每時段最少人數。想先試排，也可以直接用示範門市。',
    tip: SYNC_AVAILABLE || !LOCAL_MODE ? '按「切換門市」就能登入其他店、建立門市或登出此店。'
      : LOCAL_MODE ? '資料保存在這台裝置，換裝置前請到設定下載備份。' : '有多間門市時，可在畫面上方切換。',
  },
  {
    view: 'employees', icon: 'users', label: '員工', title: '加入員工，填寫可上班時間',
    text: '按「新增員工」填入姓名，選擇正職或兼職，再用「可上班月曆」標出不能上班或只能上部分時段的日期。',
    tip: '沒有填寫的日期會視為全天可排。',
  },
  {
    view: 'auto', icon: 'plan', label: '排班', title: '先試排，再確認人力',
    text: '點格子手動排班，或選好整週偏好後按「自動排班」。人力分布的紅色時段代表缺人，點日期就能調整。',
    tip: '草稿按「套用到週班表」後才會儲存。',
  },
];

const viewing = [
  {
    view: 'week', icon: 'week', label: '週班表', title: '查看這週的班次',
    text: '用日期兩側的箭頭切換週別，查看上下班時間、工時和休假。手機上還可以切換「依日期」和「依人員」。',
    tip: '切換「Excel 版面」可以先看列印效果，再匯出 Excel。',
  },
  {
    view: 'month', icon: 'month', label: '月班表', title: '核對整月工時與休假',
    text: '在「總表」查看每位員工的工時和休假天數，或切換到「月曆」，點選日期回到那一週。',
    tip: '日後可從「設定」開啟「新手導覽」。',
  },
];

export function FirstUseGuide({ canEdit, onClose }: { canEdit: boolean; onClose: () => void }) {
  const steps = canEdit ? [...editing, ...viewing] : viewing;
  const [index, setIndex] = useState(0);
  const step = steps[index];
  const last = index === steps.length - 1;
  const dialog = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  // 只標出目前可見的導覽入口，不切換路由，保留原本的編輯狀態。
  useLayoutEffect(() => {
    const el = dialog.current!;
    const anchors = document.querySelectorAll<HTMLElement>(`nav a[href="#/${step.view}"]`);
    const position = () => {
      const target = [...anchors].find((a) => a.offsetWidth);
      if (!target) return;
      const rect = target.getBoundingClientRect();
      el.style.setProperty('--guide-x', `${rect.left}px`);
      el.style.setProperty('--guide-y', `${rect.top}px`);
      el.style.setProperty('--guide-w', `${rect.width}px`);
      el.style.setProperty('--guide-h', `${rect.height}px`);
    };
    position();
    card.current!.scrollTop = 0;
    const observer = new ResizeObserver(position);
    anchors.forEach((a) => observer.observe(a));
    window.addEventListener('resize', position);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', position);
    };
  }, [step]);

  return (
    <dialog ref={dialog} className="first-guide no-print" aria-labelledby="guide-title"
      onCancel={onClose}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' && !last) setIndex(index + 1);
        if (e.key === 'ArrowLeft' && index) setIndex(index - 1);
      }}>
      <div className="guide-ring" aria-hidden="true" />
      <div className="guide-card" ref={card}>
        <div className="guide-heading">
          <Icon name={step.icon} size={20} />
          <b>{step.label}</b>
          <span className="spacer" />
          <span>新手導覽　{index + 1} / {steps.length}</span>
        </div>
        <div className="guide-progress" aria-hidden="true">
          {steps.map((item, i) => <span key={item.view} className={i <= index ? 'done' : ''} />)}
        </div>
        <div aria-live="polite" aria-atomic="true">
          <h2 id="guide-title">{step.title}</h2>
          <p>{step.text}</p>
          <p className="guide-tip">{step.tip}</p>
        </div>
        <div className="guide-actions">
          <button className="link-btn" onClick={onClose}>略過導覽</button>
          <span className="spacer" />
          {index > 0 && <button className="btn" onClick={() => setIndex(index - 1)}>上一步</button>}
          <button className="btn primary" autoFocus onClick={() => last ? onClose() : setIndex(index + 1)}>
            {last ? '完成' : '下一步'} <Icon name={last ? 'check' : 'right'} size={16} />
          </button>
        </div>
      </div>
    </dialog>
  );
}
