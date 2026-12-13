import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppProvider } from './context';
import { startLocalMode } from '@local';
import { installDeviceInteractions } from './device';
import './styles.css';
import './device.css';

startLocalMode();
installDeviceInteractions();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AppProvider>
      <App />
    </AppProvider>
  </StrictMode>,
);
