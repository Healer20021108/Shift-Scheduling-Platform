import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppProvider } from './context';
import { StoreGate } from './StoreAccess';
import { serverAccounts } from './api';
import { LOCAL_MODE, startLocalMode } from '@local';
import { installDeviceInteractions } from './device';
import './styles.css';
import './device.css';

installDeviceInteractions();

const root = createRoot(document.getElementById('root')!);
root.render(<div className="splash">載入中…</div>);
// 有雲端同步時，先下載其他裝置的新資料再顯示
if (!LOCAL_MODE) serverAccounts.watch();
void startLocalMode().then(() =>
  root.render(
    <StrictMode>
      <StoreGate><AppProvider><App /></AppProvider></StoreGate>
    </StrictMode>,
  ),
).catch(err => root.render(<div className="splash">門市資料無法開啟，請重新整理。{String(err)}</div>));
