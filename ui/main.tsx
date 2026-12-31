import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { createMcpAppBridge } from './bridge/mcp-app-bridge';
import './styles.css';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App bridge={createMcpAppBridge()} />
  </React.StrictMode>
);
