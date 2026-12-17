import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppProvider } from './context';
import { startLocalMode } from '@local';
import { installDeviceInteractions } from './device';
import './styles.css';
import './device.css';

installDeviceInteractions();

const root = createRoot(document.getElementById('root')!);
root.render(<div className="splash">載入中…</div>);
// 有雲端同步時，先下載其他裝置的新資料再顯示
void startLocalMode().finally(() =>
  root.render(
    <StrictMode>
      <AppProvider>
        <App />
      </AppProvider>
    </StrictMode>,
  ),
);
