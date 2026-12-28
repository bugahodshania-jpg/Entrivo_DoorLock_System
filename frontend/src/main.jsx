import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.jsx';
import LoginSplash from './components/LoginSplash.jsx';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
    <LoginSplash />
  </StrictMode>
);
